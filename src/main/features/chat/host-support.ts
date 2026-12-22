import type { AgentProfile } from "../../../shared/agent-profiles/profiles";
import type { ClaudeTurnResult } from "../../../shared/claude/turn-result";
import { createLogger } from "../../../shared/log/main";
import { tryGetMainT } from "../../i18n";
import type { AgentChannel } from "../../infra/agent/channel";
import { claudeConnectionEnv, codexConnectionEnv } from "../agent-profiles/connection-launch";
import type { PrintRunSource } from "../claude/session-activity-support";
import type { ChatAgentContext } from "../cli/commands/agent-context";
import type { WindowsAgentFiles } from "../pty/windows-shell-shim";
import type { HookInfo } from "../workspace/manager";
import type { PromptFiles } from "./prompt-files";

export const log = createLogger("chat-host");

export const VERSION_TIMEOUT_MS = 20_000;
export const CUSTOM_CLAUDE_FROM = "2.1.242";

export function missingApiKeyMessage(): string {
  return (
    tryGetMainT()?.("settings:profiles.connection.errors.missingKey") ??
    "Set the profile API key in Settings."
  );
}
export const WORKSPACE_CHAT_CLOSE_MS = 5000;
export const COMMAND_TIMEOUT_MS = 30_000;
export const COMMAND_REPLY_TIMEOUT_MS = COMMAND_TIMEOUT_MS + 5_000;

export interface ChatWorkspaceManager {
  getAgentChannel(workspaceId: string): Promise<AgentChannel>;
  tryGetAgentChannel(workspaceId: string): Promise<AgentChannel | null>;
  onProviderReady(listener: (workspaceId: string) => void): () => void;
  getSpawnHookInfo(workspaceId: string, channel: AgentChannel): Promise<HookInfo | null>;
  getWrapperBinDir(workspaceId: string): string | null;
  getWrapperAgentBin(workspaceId: string): string | null;
  getWrapperShimDir(workspaceId: string): string | null;
  isLocal?(workspaceId: string): boolean;
  peekAgentChannel?(workspaceId: string): Promise<AgentChannel | null>;
  attachHost?(workspaceId: string): string | null;
}

export const ATTACH_UNUSED_MS = 30 * 24 * 60 * 60 * 1000;
export const UNNAMED_SCAN_TIMEOUT_MS = 10 * 60 * 1000;
export const ATTACH_ROOM_BYTES = 1024 * 1024 * 1024;

export function namedRoot(root: unknown): string | null {
  if (typeof root !== "string" || root === "") return null;
  return /^[\\/]{2}/.test(root) ? null : root;
}

export interface AttachCleanups {
  add(host: string, workspaceId: string): void;
  waiting(host: string): string[];
  remove(host: string, workspaceId: string): void;
}

export const PRINT_RUN_READERS = 2;

export const PRINT_RUN_READER_METHODS = new Set([
  "initialize",
  "initialized",
  "thread/read",
  "thread/turns/list",
]);
export const PRINT_RUN_READER_THREAD_METHODS = new Set(["thread/read", "thread/turns/list"]);

export interface PrintRunReader {
  workspaceId: string;
  ownerTabId: string;
  threadId: string;
  opener?: number;
}

export function readerRefused(message: string): Error {
  return Object.assign(new Error(message), { code: "chat.reader-read-only" });
}

export interface ChatHostOptions {
  workspaceManager: ChatWorkspaceManager;
  broadcast: (event: string, args: unknown) => void;
  windowsAgentFiles?: () => Promise<WindowsAgentFiles | null>;
  promptFiles?: PromptFiles;
  onTurnResult?: (workspaceId: string, tabId: string, result: ClaudeTurnResult) => void;
  onTaskEvent?: (workspaceId: string, tabId: string, message: Record<string, unknown>) => void;
  printRunSource?: (
    workspaceId: string,
    tabId: string,
    runId: string,
  ) => PrintRunSource | undefined;
  onProgramExit?: (workspaceId: string, tabId: string) => void;
  knownChatTabs?: (workspaceId: string) => readonly string[];
  profile?: (id: string) => AgentProfile | null;
  profiles?: () => readonly AgentProfile[];
  connectionKey?: (id: string, target: string | undefined) => Promise<string | undefined>;
  agentContext?: (
    workspaceId: string,
    tabId: string,
    session?: string,
  ) => Promise<ChatAgentContext | undefined> | undefined;
  instructions?: (workspaceId: string, profile: AgentProfile, session?: string) => string;
  claudeInstructionDigests?: {
    get(workspaceId: string, sessionId: string): string | null | undefined;
    save(workspaceId: string, sessionId: string, digest: string | null): void;
  };
  savedClaudeInstructions?: (
    workspaceId: string,
    tabId: string,
  ) => { profileId?: string; instructions?: string } | undefined;
  attachCleanups?: AttachCleanups;
}

export type StartResult =
  | { ok: true; pid: number; attached: boolean; version: string | null; canonicalCwd?: string }
  | { ok: false; reason: "not-found" | "failed"; message: string };

export class AgentProfileSelectionError extends Error {}

export interface Subscription {
  channel: AgentChannel;
  revision: number;
  processes: Map<string, { generation: string; startSeq: number }>;
  dispose: () => void;
}

export interface TabIntent {
  generation: string;
  starts: Set<Promise<unknown>>;
}

export interface Launch {
  key: string;
  intent: TabIntent;
  channel: AgentChannel;
  profile: AgentProfile;
  windows: boolean;
  apiKey: string | undefined;
  profileEnv: Record<string, string>;
  program: string;
  path: string | undefined;
  env: Record<string, string>;
  version: string | null;
}

export type PreparedLaunch =
  | ({ ok: true } & Launch)
  | { ok: false; reason: "not-found" | "failed"; message: string };

export function launchConnectionEnv(
  profile: AgentProfile,
  apiKey: string | undefined,
): Record<string, string> {
  return profile.agent === "claude"
    ? claudeConnectionEnv(profile.connection, apiKey)
    : codexConnectionEnv(profile.connection, apiKey);
}

export interface WorkspaceChatClose {
  readonly channel: AgentChannel | null;
  readonly deadline: number;
  readonly expired: Promise<never>;
}

export function chatExitLine(
  tab: string,
  payload: Record<string, unknown>,
  heldMb: number | undefined,
): { text: string; abnormal: boolean; exit: string } {
  const signal = typeof payload.signal === "string" ? payload.signal : null;
  const code = typeof payload.code === "number" ? payload.code | 0 : null;
  const exit = signal ?? String(code);
  if (payload.stopped === true) {
    return {
      text: `a chat program was stopped (tab=${tab}, code=${String(code)})`,
      abnormal: false,
      exit,
    };
  }
  if (!signal && (code === 0 || code === null)) {
    return {
      text: `a chat program exited (tab=${tab}, code=${String(code)})`,
      abnormal: false,
      exit,
    };
  }
  const detail = [`tab=${tab}`, `code=${String(code)}`];
  if (signal) detail.push(`signal=${signal}`);
  if (heldMb !== undefined) detail.push(`last seen holding ${heldMb} MB`);
  return { text: `a chat program exited (${detail.join(", ")})`, abnormal: true, exit };
}
