import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { NumberSchema } from "../../../../packages/remote-protocol/src/validation";
import {
  AgentManifestSchema,
  findLspBinary,
  type LspBinaryManifestEntry,
} from "../../../shared/agent/manifest";
import { createLogger } from "../../../shared/log/main";
import {
  type CompletionArgs,
  type CompletionList,
  CompletionTriggerKind,
  type SignatureHelpArgs,
  TextDocumentContentChangeEventSchema,
  TextDocumentIdentifierSchema,
  TextDocumentItemSchema,
} from "../../../shared/lsp";
import type { LspServerSpec } from "../../../shared/lsp/config";
import type { LspLogLevel, LspStopReason } from "../../../shared/lsp/status";
import {
  LSP_COMPLETION_RESOLVE_TIMEOUT_MS,
  LSP_COMPLETION_TIMEOUT_MS,
  LSP_DEFINITION_TIMEOUT_MS,
  LSP_DOCUMENT_HIGHLIGHT_TIMEOUT_MS,
  LSP_DOCUMENT_SYMBOL_TIMEOUT_MS,
  LSP_HOVER_TIMEOUT_MS,
  LSP_REFERENCES_TIMEOUT_MS,
  LSP_SEMANTIC_TOKENS_TIMEOUT_MS,
  LSP_SIGNATURE_HELP_TIMEOUT_MS,
  LSP_WORKSPACE_SYMBOL_TIMEOUT_MS,
} from "../../../shared/util/timing-constants";
import type { AgentChannel } from "../../infra/agent/channel";
import { getAgentDistDir } from "../../infra/agent/getAgentBinDir";
import type { LspBootstrapProgressEvent } from "../../infra/agent/ssh/ssh-bootstrap/index";
import type { AgentLspServer } from "./agent-lsp-server";
import { isObjectLike } from "./utils";

export const log = createLogger("lsp-agent");

export type EventCallback = (args: unknown) => void;

export interface PendingServerRequest {
  channel: AgentChannel;
  serverId: string;
  agentRequestId: string;
}

export interface PendingSpawn {
  channel: AgentChannel;
  workspaceId: string;
  languageId: string;
  correlationId: string;
  signal: AbortSignal;
}

export interface ServerContext {
  workspaceId: string;
  languageId: string;
}

export interface ServerStartup extends ServerContext {
  readonly controller: AbortController;
  readonly promise: Promise<AgentLspServer | null>;
}

export interface AgentSpawnResult {
  serverId: string;
  capabilities?: unknown;
}

export const DIAGNOSTICS_DEBOUNCE_MS = 100;
export const DIAGNOSTICS_LEADING_IDLE_MS = 500;

export interface AgentLspWorkspaceManager {
  getAgentChannel(workspaceId: string): Promise<AgentChannel>;
  ensureRemoteLspServer?(
    workspaceId: string,
    request: {
      readonly binaryName: string;
      readonly languageId: string;
      readonly args: readonly string[];
    },
    onProgress?: (event: LspBootstrapProgressEvent) => void,
  ): Promise<{ readonly binaryPath: string; readonly args: readonly string[] } | null>;
}

export const DidOpenArgsSchema = TextDocumentItemSchema.extend({
  workspaceId: z.string(),
  workspaceRoot: z.string(),
});

export const WorkspaceScopedUriArgsSchema = z.object({
  workspaceId: z.string(),
  uri: TextDocumentIdentifierSchema.shape.uri,
});

export const DidChangeArgsSchema = WorkspaceScopedUriArgsSchema.extend({
  version: TextDocumentItemSchema.shape.version,
  contentChanges: z.array(TextDocumentContentChangeEventSchema),
});

export const DidSaveArgsSchema = WorkspaceScopedUriArgsSchema.extend({
  text: TextDocumentItemSchema.shape.text.optional(),
});

export const DidCloseArgsSchema = WorkspaceScopedUriArgsSchema;

export const WorkspaceSymbolArgsSchema = z.object({
  workspaceId: z.string(),
  query: z.string(),
});

export const STOP_REASON_TEXT: Record<LspStopReason, string> = {
  idle: "idle timeout",
  evicted: "evicted by LRU cap",
  off: "turned off",
  restart: "restarted",
  agent: "agent exited",
  crashed: "server exited",
};

export const MESSAGE_LOG_LEVELS: Record<number, LspLogLevel> = {
  1: "error",
  2: "warning",
  3: "info",
  4: "log",
  5: "log",
};

export const LogMessageParamsSchema = z.object({ type: NumberSchema, message: z.string() });

export const SERVER_EVENT_METHODS = new Set<string>([
  "window/logMessage",
  "window/showMessage",
  "window/showMessageRequest",
  "window/workDoneProgress/create",
  "$/progress",
]);

export const REQUEST_TIMEOUT_MS: Record<string, number> = {
  hover: LSP_HOVER_TIMEOUT_MS,
  definition: LSP_DEFINITION_TIMEOUT_MS,
  completion: LSP_COMPLETION_TIMEOUT_MS,
  completionResolve: LSP_COMPLETION_RESOLVE_TIMEOUT_MS,
  signatureHelp: LSP_SIGNATURE_HELP_TIMEOUT_MS,
  references: LSP_REFERENCES_TIMEOUT_MS,
  documentHighlight: LSP_DOCUMENT_HIGHLIGHT_TIMEOUT_MS,
  documentSymbol: LSP_DOCUMENT_SYMBOL_TIMEOUT_MS,
  workspaceSymbol: LSP_WORKSPACE_SYMBOL_TIMEOUT_MS,
  semanticTokens: LSP_SEMANTIC_TOKENS_TIMEOUT_MS,
};

export class LspServerNotFoundError extends Error {
  constructor(
    readonly binary: string,
    userPath: string | undefined,
  ) {
    super(
      userPath
        ? `${binary} was found neither at ${userPath} nor on the PATH`
        : `${binary} was not found on the PATH or where its installer puts it`,
    );
    this.name = "LspServerNotFoundError";
  }
}

export class LspRequestTimeoutError extends Error {
  readonly kind = "lsp-request-timeout";
  constructor(method: string, timeoutMs: number) {
    super(`LSP request ${method} timed out after ${timeoutMs}ms`);
    this.name = "LspRequestTimeoutError";
  }
}

export interface AgentLspHostOptions {
  maxActiveWorkspaces?: number | (() => number);
  initializationOptions?: (languageId: string, preset: LspServerSpec) => unknown;
  serverPath?: (languageId: string) => string | undefined;
  isLanguageEnabled?: (workspaceId: string, languageId: string) => boolean;
}

export interface RequestSpec<A> {
  argsSchema: z.ZodType<A>;
  lspMethod: string;
  capabilityKey: string;
  emptyResponse: unknown;
  outSchema: z.ZodType;
  params: (args: A) => unknown;
  transform?: (raw: unknown) => unknown;
}

export async function withRequestTimeout<T>(
  exec: (signal: AbortSignal) => Promise<T>,
  externalSignal: AbortSignal | undefined,
  methodName: string,
): Promise<T> {
  const timeoutMs = REQUEST_TIMEOUT_MS[methodName];
  if (timeoutMs === undefined) {
    return exec(externalSignal ?? new AbortController().signal);
  }

  const internal = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => internal.abort();
  if (externalSignal) {
    if (externalSignal.aborted) internal.abort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    internal.abort();
  }, timeoutMs);

  try {
    return await exec(internal.signal);
  } catch (error) {
    if (timedOut && !externalSignal?.aborted) {
      throw new LspRequestTimeoutError(methodName, timeoutMs);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

export interface LspServerCommand {
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export function resolveLocalLspCommand(preset: LspServerSpec): LspServerCommand {
  const fromManifest = resolveLspCommandFromManifest(preset);
  if (fromManifest) return fromManifest;
  return { binaryPath: resolveDevBundledBinary(preset.binary), args: preset.args };
}

export function resolveLspCommandFromManifest(
  preset: LspServerSpec,
  distDir = getAgentDistDir(),
): LspServerCommand | null {
  const lsp = findBundledLsp(preset, distDir);
  if (!lsp) return null;
  const extractedDir = path.join(distDir, "lsp", `${lsp.name}-${lsp.version}`);
  const entry = path.join(extractedDir, lsp.entry);
  if (!fs.existsSync(entry)) return null;
  return {
    binaryPath: process.execPath,
    args: [entry, ...preset.args],
    env: { ELECTRON_RUN_AS_NODE: "1" },
  };
}

export function bundledServerInfo(
  preset: LspServerSpec,
  distDir = getAgentDistDir(),
): { name: string; version: string } | undefined {
  const lsp = findBundledLsp(preset, distDir);
  return lsp ? { name: lsp.packageName, version: lsp.version } : undefined;
}

export function findBundledLsp(
  preset: LspServerSpec,
  distDir: string,
): LspBinaryManifestEntry | null {
  const manifestPath = path.join(distDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const manifest = AgentManifestSchema.parse(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
    return findLspBinary(manifest, { name: preset.binary }) ?? null;
  } catch {
    return null;
  }
}

export function resolveDevBundledBinary(binary: string): string {
  const bundledPath = path.resolve(__dirname, "../../../node_modules/.bin", binary);
  if (fs.existsSync(bundledPath)) return bundledPath;
  return path.resolve(process.cwd(), "node_modules/.bin", binary);
}

export function textDocumentPositionParams(args: { uri: string; line: number; character: number }) {
  return {
    textDocument: { uri: args.uri },
    position: { line: args.line, character: args.character },
  };
}

export const EMPTY_COMPLETION_LIST: CompletionList = { isIncomplete: false, items: [] };

export function completionParams(args: CompletionArgs) {
  if (args.triggerKind === undefined) return textDocumentPositionParams(args);
  return {
    ...textDocumentPositionParams(args),
    context: {
      triggerKind: args.triggerKind,
      ...(args.triggerKind === CompletionTriggerKind.TriggerCharacter
        ? { triggerCharacter: args.triggerCharacter }
        : {}),
    },
  };
}

export function completionTriggerCharacters(server: AgentLspServer): string[] {
  const provider = server.getCapabilityValue("completionProvider");
  if (!isObjectLike(provider) || !Array.isArray(provider.triggerCharacters)) return [];
  return provider.triggerCharacters.filter((c): c is string => typeof c === "string");
}

export function signatureHelpParams(args: SignatureHelpArgs) {
  return {
    ...textDocumentPositionParams(args),
    context: {
      triggerKind: args.triggerKind,
      ...(args.triggerCharacter !== undefined ? { triggerCharacter: args.triggerCharacter } : {}),
      isRetrigger: args.isRetrigger,
      ...(args.activeSignatureHelp ? { activeSignatureHelp: args.activeSignatureHelp } : {}),
    },
  };
}

export function signatureHelpTriggerCharacters(server: AgentLspServer): string[] {
  const provider = server.getCapabilityValue("signatureHelpProvider");
  if (!isObjectLike(provider) || !Array.isArray(provider.triggerCharacters)) return [];
  return provider.triggerCharacters.filter((c): c is string => typeof c === "string");
}

export function referencesParams(args: {
  uri: string;
  line: number;
  character: number;
  includeDeclaration: boolean;
}) {
  return {
    ...textDocumentPositionParams(args),
    context: { includeDeclaration: args.includeDeclaration },
  };
}

export function documentSymbolParams(args: { uri: string }) {
  return { textDocument: { uri: args.uri } };
}

export function semanticTokensParams(args: { uri: string }) {
  return { textDocument: { uri: args.uri } };
}

export function normalizeSemanticTokensResult(
  raw: unknown,
): { resultId?: string; data: number[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.data)) return null;
  return {
    resultId: typeof r.resultId === "string" ? r.resultId : undefined,
    data: r.data as number[],
  };
}

export function extractServerTokenTypes(capabilityValue: unknown): string[] {
  if (!capabilityValue || typeof capabilityValue !== "object") return [];
  const cap = capabilityValue as Record<string, unknown>;
  const legend = cap.legend;
  if (!legend || typeof legend !== "object") return [];
  const tokenTypes = (legend as Record<string, unknown>).tokenTypes;
  if (!Array.isArray(tokenTypes)) return [];
  return tokenTypes.filter((t): t is string => typeof t === "string");
}
