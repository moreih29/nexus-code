import { z } from "zod";
import {
  DocumentHighlightSchema,
  DocumentSymbolSchema,
  HoverResultSchema,
  LocationSchema,
  ReferencesArgsSchema,
  TextDocumentPositionArgsSchema,
} from "../../../shared/lsp";
import type {
  LspLogEntry,
  LspServerMemory,
  LspServerStatus,
  LspStopReason,
} from "../../../shared/lsp/status";
import type { AgentChannel } from "../../infra/agent/channel";
import { AgentLspHostDocuments } from "./agent-host-documents";
import {
  type AgentLspHostOptions,
  type AgentLspWorkspaceManager,
  DidCloseArgsSchema,
  documentSymbolParams,
  log,
  referencesParams,
  STOP_REASON_TEXT,
  textDocumentPositionParams,
} from "./agent-host-support";
import type { AgentLspServer } from "./agent-lsp-server";
import type { LspHostCallOptions, LspHostHandle } from "./host";
import { parseStatsResult } from "./payloads";
import {
  normalizeDefinitionResult,
  normalizeDocumentHighlightResult,
  normalizeDocumentSymbolResult,
  normalizeHoverResult,
} from "./result-normalizers";

export {
  type AgentLspHostOptions,
  type AgentLspWorkspaceManager,
  bundledServerInfo,
  LspRequestTimeoutError,
  LspServerNotFoundError,
  resolveLspCommandFromManifest,
} from "./agent-host-support";

class AgentLspHostHandleImpl extends AgentLspHostDocuments implements LspHostHandle {
  async call(method: string, args: unknown, opts: LspHostCallOptions = {}): Promise<unknown> {
    if (this.disposed) {
      if (AgentLspHostHandleImpl.NOTIFICATION_METHODS.has(method)) {
        return null;
      }
      throw new Error("LSP host disposed");
    }

    switch (method) {
      case "didOpen":
        return this.didOpen(args);
      case "didChange":
        return this.didChange(args);
      case "didSave":
        return this.didSave(args);
      case "didClose":
        return this.didClose(args);
      case "hover":
        return this.requestByUri(
          args,
          opts,
          {
            argsSchema: TextDocumentPositionArgsSchema,
            lspMethod: "textDocument/hover",
            capabilityKey: "hoverProvider",
            emptyResponse: null,
            outSchema: HoverResultSchema.nullable(),
            params: textDocumentPositionParams,
            transform: normalizeHoverResult,
          },
          "hover",
        );
      case "definition":
        return this.requestByUri(
          args,
          opts,
          {
            argsSchema: TextDocumentPositionArgsSchema,
            lspMethod: "textDocument/definition",
            capabilityKey: "definitionProvider",
            emptyResponse: [],
            outSchema: z.array(LocationSchema),
            params: textDocumentPositionParams,
            transform: normalizeDefinitionResult,
          },
          "definition",
        );
      case "completion":
        return this.completion(args, opts);
      case "completionResolve":
        return this.completionResolve(args, opts);
      case "signatureHelp":
        return this.signatureHelp(args, opts);
      case "references":
        return this.requestByUri(
          args,
          opts,
          {
            argsSchema: ReferencesArgsSchema,
            lspMethod: "textDocument/references",
            capabilityKey: "referencesProvider",
            emptyResponse: [],
            outSchema: z.array(LocationSchema),
            params: referencesParams,
            transform: normalizeDefinitionResult,
          },
          "references",
        );
      case "documentHighlight":
        return this.requestByUri(
          args,
          opts,
          {
            argsSchema: TextDocumentPositionArgsSchema,
            lspMethod: "textDocument/documentHighlight",
            capabilityKey: "documentHighlightProvider",
            emptyResponse: [],
            outSchema: z.array(DocumentHighlightSchema),
            params: textDocumentPositionParams,
            transform: normalizeDocumentHighlightResult,
          },
          "documentHighlight",
        );
      case "documentSymbol":
        return this.requestByUri(
          args,
          opts,
          {
            argsSchema: DidCloseArgsSchema,
            lspMethod: "textDocument/documentSymbol",
            capabilityKey: "documentSymbolProvider",
            emptyResponse: [],
            outSchema: z.array(DocumentSymbolSchema),
            params: documentSymbolParams,
            transform: normalizeDocumentSymbolResult,
          },
          "documentSymbol",
        );
      case "workspaceSymbol":
        return this.workspaceSymbol(args, opts);
      case "semanticTokens":
        return this.semanticTokensByUri(args, opts);
      default:
        throw new Error(`unknown method: ${method}`);
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.diagnosticsDebouncer.clearAll();
    for (const startup of this.serverStartups.values()) startup.controller.abort();
    this.serverStartups.clear();
    const shutdowns = Array.from(this.serversById.values(), (server) => server.dispose());
    this.serversById.clear();
    this.workspaceServers.clear();
    this.uriIndex.clear();
    this.workspaceLastActivity.clear();
    this.serverTimeoutCount.clear();
    this.serverSpawnedAt.clear();
    this.pendingServerRequests.clear();
    this.pendingSpawnByCorrelation.clear();
    this.pendingSpawnByServerId.clear();
    for (const disposers of this.channelDisposers.values()) {
      for (const dispose of disposers) dispose();
    }
    this.channelDisposers.clear();
    this.listeners.clear();
    await Promise.allSettled([...shutdowns, ...this.serverSpawnRequests]);
  }

  disposeLanguage(
    workspaceId: string,
    languageId: string,
    reason: LspStopReason,
    options: { reopen?: boolean } = {},
  ): void {
    this.disposeServers((w, l) => w === workspaceId && l === languageId, reason, options);
  }

  disposeServers(
    matches: (workspaceId: string, languageId: string) => boolean,
    reason: LspStopReason,
    options: { reopen?: boolean } = {},
  ): void {
    if (this.disposed) return;
    if (reason === "off") {
      for (const [key, { workspaceId, languageId, controller }] of this.serverStartups) {
        if (!matches(workspaceId, languageId)) continue;
        controller.abort();
        this.serverStartups.delete(key);
        if (this.workspaceServers.get(workspaceId)?.has(languageId)) continue;
        this.status.stopped(workspaceId, languageId, reason, STOP_REASON_TEXT[reason]);
        this.emit("workspaceLspReset", {
          workspaceId,
          languageId,
          reason: STOP_REASON_TEXT[reason],
        });
      }
    }
    for (const [workspaceId, servers] of Array.from(this.workspaceServers)) {
      for (const languageId of Array.from(servers.keys())) {
        if (matches(workspaceId, languageId)) {
          this.disposeWorkspaceServers(workspaceId, reason, { languageId, reopen: options.reopen });
        }
      }
    }
    for (const { workspaceId, languageId } of this.status.givenUp()) {
      if (!matches(workspaceId, languageId)) continue;
      this.status.resetFailures(workspaceId, languageId, reason);
      if (options.reopen) {
        this.emit("workspaceLspReset", {
          workspaceId,
          languageId,
          reason: STOP_REASON_TEXT[reason],
          reopen: true,
        });
      }
    }
  }

  restartLanguage(workspaceId: string, languageId: string): void {
    if (this.disposed) return;
    if (this.workspaceServers.get(workspaceId)?.has(languageId)) {
      this.disposeLanguage(workspaceId, languageId, "restart", { reopen: true });
      return;
    }
    this.status.resetFailures(workspaceId, languageId, "restart");
    this.emit("workspaceLspReset", {
      workspaceId,
      languageId,
      reason: STOP_REASON_TEXT.restart,
      reopen: true,
    });
  }

  enforceMaxActiveWorkspaces(): void {
    if (this.disposed) return;
    while (this.workspaceServers.size > this.maxActiveWorkspaces()) {
      const lru = this.leastRecentlyUsedWorkspace(null);
      if (!lru) return;
      this.disposeWorkspaceServers(lru, "evicted");
    }
  }

  serverStatuses(): LspServerStatus[] {
    return this.status.list();
  }

  serverLog(workspaceId: string, languageId: string, afterSeq?: number): LspLogEntry[] {
    return this.status.logEntries(workspaceId, languageId, afterSeq);
  }

  async serverMemory(workspaceId: string): Promise<LspServerMemory[]> {
    const byChannel = new Map<AgentChannel, AgentLspServer[]>();
    for (const server of this.workspaceServers.get(workspaceId)?.values() ?? []) {
      byChannel.set(server.channel, [...(byChannel.get(server.channel) ?? []), server]);
    }
    const results = await Promise.all(
      Array.from(byChannel, async ([channel, servers]) => {
        try {
          const stats = parseStatsResult(await channel.call("lsp.stats", {}));
          return servers.flatMap((server) => {
            const entry = stats.find((s) => s.serverId === server.serverId);
            return entry ? [{ languageId: server.languageId, rssBytes: entry.rssBytes }] : [];
          });
        } catch (error) {
          log.warn(`lsp.stats failed: ${(error as Error).message}`);
          return [];
        }
      }),
    );
    return results.flat();
  }

  forgetWorkspace(workspaceId: string): void {
    this.status.forgetWorkspace(workspaceId);
  }
}

export function startAgentLspHost(
  workspaceManager: AgentLspWorkspaceManager,
  options: AgentLspHostOptions = {},
): LspHostHandle {
  return new AgentLspHostHandleImpl(workspaceManager, options);
}
