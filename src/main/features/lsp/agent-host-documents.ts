import { z } from "zod";
import {
  CANONICAL_TOKEN_TYPES,
  CompletionArgsSchema,
  CompletionItemSchema,
  CompletionListSchema,
  CompletionResolveArgsSchema,
  CompletionTriggerKind,
  remapSemanticTokenData,
  SemanticTokensArgsSchema,
  SemanticTokensResultSchema,
  SignatureHelpArgsSchema,
  SignatureHelpSchema,
  SignatureHelpTriggerKind,
  SymbolInformationSchema,
} from "../../../shared/lsp";
import { resolveLspPresetLanguageId } from "../../../shared/lsp/config";
import { AgentLspHostChannel } from "./agent-host-channel";
import {
  completionParams,
  completionTriggerCharacters,
  DidChangeArgsSchema,
  DidCloseArgsSchema,
  DidOpenArgsSchema,
  DidSaveArgsSchema,
  EMPTY_COMPLETION_LIST,
  extractServerTokenTypes,
  LspRequestTimeoutError,
  log,
  normalizeSemanticTokensResult,
  type RequestSpec,
  semanticTokensParams,
  signatureHelpParams,
  signatureHelpTriggerCharacters,
  WorkspaceSymbolArgsSchema,
  withRequestTimeout,
} from "./agent-host-support";
import type { LspHostCallOptions } from "./host";
import {
  normalizeCompletionItem,
  normalizeCompletionResult,
  normalizeSignatureHelpResult,
  normalizeWorkspaceSymbolResult,
} from "./result-normalizers";

export abstract class AgentLspHostDocuments extends AgentLspHostChannel {
  protected async didOpen(args: unknown): Promise<null> {
    const parsed = DidOpenArgsSchema.parse(args);
    const presetLanguageId = resolveLspPresetLanguageId(parsed.languageId);
    if (!presetLanguageId) return null;

    this.touchWorkspace(parsed.workspaceId);
    const server = await this.getOrCreateServer(
      parsed.workspaceId,
      parsed.languageId,
      parsed.workspaceRoot,
    );
    if (!server) return null;

    await server.notifyTextDocumentDidOpen({
      textDocument: {
        uri: parsed.uri,
        languageId: parsed.languageId,
        version: parsed.version,
        text: parsed.text,
      },
    });
    this.recordUriOwnership(parsed.workspaceId, parsed.uri, presetLanguageId);
    return null;
  }

  protected async didChange(args: unknown): Promise<null> {
    const parsed = DidChangeArgsSchema.parse(args);
    const routed = this.findServer(parsed.workspaceId, parsed.uri);
    if (!routed) return null;
    this.touchWorkspace(parsed.workspaceId);

    await routed.server.notifyTextDocumentDidChange({
      textDocument: { uri: parsed.uri, version: parsed.version },
      contentChanges: parsed.contentChanges,
    });
    return null;
  }

  protected async didSave(args: unknown): Promise<null> {
    const parsed = DidSaveArgsSchema.parse(args);
    const routed = this.findServer(parsed.workspaceId, parsed.uri);
    if (!routed) return null;
    this.touchWorkspace(parsed.workspaceId);

    await routed.server.notifyTextDocumentDidSave({
      textDocument: { uri: parsed.uri },
      ...(parsed.text !== undefined ? { text: parsed.text } : {}),
    });
    return null;
  }

  protected async didClose(args: unknown): Promise<null> {
    const parsed = DidCloseArgsSchema.parse(args);
    const routed = this.findServer(parsed.workspaceId, parsed.uri);
    if (!routed) return null;
    this.touchWorkspace(parsed.workspaceId);

    await routed.server.notifyTextDocumentDidClose({
      textDocument: { uri: parsed.uri },
    });
    this.diagnosticsDebouncer.flush(parsed.workspaceId, parsed.uri);
    this.dropUriOwnership(parsed.workspaceId, parsed.uri);
    return null;
  }

  protected async requestByUri<A extends { workspaceId: string; uri: string }>(
    args: unknown,
    opts: LspHostCallOptions,
    spec: RequestSpec<A>,
    methodName: string,
  ) {
    const parsed = spec.argsSchema.parse(args);
    const routed = this.findServer(parsed.workspaceId, parsed.uri);
    if (!routed) {
      return spec.outSchema.parse(spec.emptyResponse);
    }
    if (!routed.server.hasCapability(spec.capabilityKey)) {
      return spec.outSchema.parse(spec.emptyResponse);
    }
    this.touchWorkspace(parsed.workspaceId);

    let raw: unknown;
    try {
      raw = await withRequestTimeout(
        (signal) => routed.server.request(spec.lspMethod, spec.params(parsed), { signal }),
        opts.signal,
        methodName,
      );
    } catch (error) {
      if (error instanceof LspRequestTimeoutError) {
        this.trackTimeout(routed.context.workspaceId, routed.context.languageId);
      }
      throw error;
    }
    this.resetTimeoutCount(routed.context.workspaceId, routed.context.languageId);
    const normalized = spec.transform ? spec.transform(raw) : raw;
    return spec.outSchema.parse(normalized);
  }

  protected async completion(args: unknown, opts: LspHostCallOptions): Promise<unknown> {
    const parsed = CompletionArgsSchema.parse(args);
    if (
      parsed.triggerKind === CompletionTriggerKind.TriggerCharacter &&
      parsed.triggerCharacter !== undefined
    ) {
      const routed = this.findServer(parsed.workspaceId, parsed.uri);
      if (routed && !completionTriggerCharacters(routed.server).includes(parsed.triggerCharacter)) {
        return EMPTY_COMPLETION_LIST;
      }
    }
    return this.requestByUri(
      parsed,
      opts,
      {
        argsSchema: CompletionArgsSchema,
        lspMethod: "textDocument/completion",
        capabilityKey: "completionProvider",
        emptyResponse: EMPTY_COMPLETION_LIST,
        outSchema: CompletionListSchema,
        params: completionParams,
        transform: normalizeCompletionResult,
      },
      "completion",
    );
  }

  protected async completionResolve(args: unknown, opts: LspHostCallOptions): Promise<unknown> {
    const parsed = CompletionResolveArgsSchema.parse(args);
    const routed = this.findServer(parsed.workspaceId, parsed.uri);
    if (!routed?.server.hasCapability("completionProvider", "resolveProvider")) return parsed.item;
    this.touchWorkspace(parsed.workspaceId);

    let raw: unknown;
    try {
      raw = await withRequestTimeout(
        (signal) => routed.server.request("completionItem/resolve", parsed.item, { signal }),
        opts.signal,
        "completionResolve",
      );
    } catch (error) {
      if (error instanceof LspRequestTimeoutError) {
        this.trackTimeout(routed.context.workspaceId, routed.context.languageId);
      }
      throw error;
    }
    this.resetTimeoutCount(routed.context.workspaceId, routed.context.languageId);
    return CompletionItemSchema.parse(normalizeCompletionItem(raw) ?? parsed.item);
  }

  protected async signatureHelp(args: unknown, opts: LspHostCallOptions): Promise<unknown> {
    const parsed = SignatureHelpArgsSchema.parse(args);
    if (
      parsed.triggerKind === SignatureHelpTriggerKind.TriggerCharacter &&
      parsed.triggerCharacter !== undefined &&
      !parsed.isRetrigger
    ) {
      const routed = this.findServer(parsed.workspaceId, parsed.uri);
      if (
        routed &&
        !signatureHelpTriggerCharacters(routed.server).includes(parsed.triggerCharacter)
      ) {
        return null;
      }
    }
    return this.requestByUri(
      parsed,
      opts,
      {
        argsSchema: SignatureHelpArgsSchema,
        lspMethod: "textDocument/signatureHelp",
        capabilityKey: "signatureHelpProvider",
        emptyResponse: null,
        outSchema: SignatureHelpSchema.nullable(),
        params: signatureHelpParams,
        transform: normalizeSignatureHelpResult,
      },
      "signatureHelp",
    );
  }

  protected async semanticTokensByUri(args: unknown, opts: LspHostCallOptions): Promise<unknown> {
    const parsed = SemanticTokensArgsSchema.parse(args);
    const routed = this.findServer(parsed.workspaceId, parsed.uri);
    if (!routed) return null;
    if (!routed.server.hasCapability("semanticTokensProvider")) return null;
    this.touchWorkspace(parsed.workspaceId);

    const serverLegend = extractServerTokenTypes(
      routed.server.getCapabilityValue("semanticTokensProvider"),
    );

    let raw: unknown;
    try {
      raw = await withRequestTimeout(
        (signal) =>
          routed.server.request("textDocument/semanticTokens/full", semanticTokensParams(parsed), {
            signal,
          }),
        opts.signal,
        "semanticTokens",
      );
    } catch (error) {
      if (error instanceof LspRequestTimeoutError) {
        this.trackTimeout(routed.context.workspaceId, routed.context.languageId);
      }
      throw error;
    }
    this.resetTimeoutCount(routed.context.workspaceId, routed.context.languageId);

    const normalized = normalizeSemanticTokensResult(raw);
    if (!normalized) return SemanticTokensResultSchema.nullable().parse(null);

    const remappedData = remapSemanticTokenData(
      normalized.data,
      serverLegend,
      CANONICAL_TOKEN_TYPES,
    );

    return SemanticTokensResultSchema.nullable().parse({
      resultId: normalized.resultId,
      data: remappedData,
    });
  }

  protected async workspaceSymbol(args: unknown, opts: LspHostCallOptions): Promise<unknown[]> {
    const parsed = WorkspaceSymbolArgsSchema.parse(args);
    const servers = Array.from(
      this.workspaceServers.get(parsed.workspaceId)?.values() ?? [],
    ).filter((server) => server.hasCapability("workspaceSymbolProvider"));
    if (servers.length === 0) return [];
    this.touchWorkspace(parsed.workspaceId);

    const settled = await Promise.allSettled(
      servers.map(async (server) => {
        let raw: unknown;
        try {
          raw = await withRequestTimeout(
            (signal) => server.request("workspace/symbol", { query: parsed.query }, { signal }),
            opts.signal,
            "workspaceSymbol",
          );
        } catch (error) {
          if (error instanceof LspRequestTimeoutError) {
            this.trackTimeout(server.workspaceId, server.languageId);
          }
          throw error;
        }
        this.resetTimeoutCount(server.workspaceId, server.languageId);
        return normalizeWorkspaceSymbolResult(raw);
      }),
    );
    const merged: unknown[] = [];
    for (const item of settled) {
      if (item.status === "fulfilled" && Array.isArray(item.value)) {
        merged.push(...item.value);
      } else if (item.status === "rejected") {
        log.warn(
          `workspace/symbol request failed: ${(item.reason as Error)?.message ?? String(item.reason)}`,
        );
      }
    }
    return z.array(SymbolInformationSchema).parse(merged);
  }
}
