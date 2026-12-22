import type { ProfileConnection } from "../../../../shared/agent-profiles/connection";
import { profileOf } from "../../../../shared/agent-profiles/profiles";
import type { RelayedMessage, RelaySender } from "../../../../shared/chat/relay";
import { createLogger } from "../../../../shared/log/renderer";
import type { ChatChosen, ProfileMove } from "../../../../shared/types/layout";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import { useAgentProfilesStore } from "../../../state/stores/agent-profiles";
import type { ChatLine, ChatModel, ImageBlock } from "../model";
import type { ChatTabState } from "../store";
import type { ListedKey } from "./config";
import type { HistoryCut } from "./history";
import { mainCallContextTokens } from "./stream-model";

export const CLAUDE_NOT_RUNNING = "Claude is not running";

export const log = createLogger("chat");

export const CONTROL_TIMEOUT_MS = 15_000;
export const SIDE_QUESTION_TIMEOUT_MS = 180_000;
export const TITLE_FROM_CHARS = 2_000;

export const COMMAND_DONE_MS = 10_000;
export const GOAL_SYNC_MS = [500, 2_500];
export const GOAL_STOP_MS = 10_000;

export const listedConfigKeys = new Map<string, Promise<ListedKey[] | null>>();

export const USAGE_TIMEOUT_MS = 60_000;

export const CONTEXT_RETRY_MS = 3_000;
export const MCP_EMPTY_RETRY_MS = 2_000;
export const MCP_EMPTY_ASKS = 4;

export interface TranscriptSource {
  sessionId: string;
  profileId?: string;
  cut?: HistoryCut;
  title?: string;
  logTruncated?: boolean;
  appended?: ChatModel;
}

export const PANEL_REQUESTS = {
  context: "get_context_usage",
  usage: "get_usage",
  mcp: "mcp_status",
} as const;

export type PanelPart = keyof typeof PANEL_REQUESTS;

export interface ForkPoint {
  sessionId: string;
  at?: string;
  title?: string;
  profileId?: string;
}

export interface ChatTabTarget {
  workspaceId: string;
  tabId: string;
  cwd: string;
  sessionId?: string;
  fork?: ForkPoint;
  profileId?: string;
  moves?: readonly ProfileMove[];
  chosen?: ChatChosen;
}

export interface ChatTabHooks {
  instructions?: (sessionId?: string) => string;
  mergedInstructions?: (profileId: string | undefined, session: string) => string;
  onSession?: (sessionId: string) => void;
  onCopied?: (from: string, to: string, at: number) => void;
  onTarget?: (target: { sessionId?: string; fork?: ForkPoint }) => void;
  onFirstMessage?: (text: string) => void;
  onTitle?: (title: string) => void;
  onRename?: (title: string) => void;
  onProfile?: (profileId: string) => void;
  onMoves?: (moves: readonly ProfileMove[]) => void;
  onRelayed?: (record: RelayedMessage) => void;
  relayedFrom?: (id: string) => RelaySender | undefined;
  onChosen?: (chosen: ChatChosen) => void;
  onPeerWritten?: (id: string) => void;
  onTurnEnd?: (model: ChatModel) => void;
}

export interface RewindPreview {
  canRewind: boolean;
  error?: string;
  filesChanged: string[];
  insertions: number;
  deletions: number;
}

export interface StartArgs {
  resume?: string;
  fork?: boolean;
  resumeAt?: string;
  resetLog?: boolean;
  connectionChanged?: boolean;
}

export type PermissionAnswer =
  | {
      kind: "allow";
      updatedInput?: Record<string, unknown>;
      updatedPermissions?: unknown[];
    }
  | {
      kind: "allow-always";
      suggestions?: unknown[];
    }
  | { kind: "deny"; message?: string }
  | { kind: "deny-stop"; message?: string };

export interface PendingControl {
  resolve: (response: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let requestCounter = 0;

export function nextRequestId(): string {
  requestCounter += 1;
  return `app-${Date.now().toString(36)}-${requestCounter}`;
}

export function savedProfileConnection(
  profileId: string | undefined,
): ProfileConnection | undefined {
  return profileOf(useAgentProfilesStore.getState().config, "claude", profileId).connection;
}

export function liveClaudeResult(line: ChatLine): boolean {
  return (
    !line.replay &&
    line.dir === "out" &&
    (line.message as { type?: string } | undefined)?.type === "result"
  );
}

export function liveExit(line: ChatLine): boolean {
  return (
    !line.replay &&
    line.dir === "sys" &&
    (line.message as { event?: string } | undefined)?.event === "exit"
  );
}

export function liveMainCall(line: ChatLine): boolean {
  return !line.replay && line.dir === "out" && mainCallContextTokens(line.message) !== undefined;
}

export function phaseAfter(phase: ChatTabState["phase"], model: ChatModel): ChatTabState["phase"] {
  if (model.process === "exited" && (phase === "ready" || phase === "held")) return "ended";
  if (model.process === "running" && (phase === "ended" || phase === "held")) return "ready";
  return phase;
}

export function profileArg(profileId: string | undefined): { profileId?: string } {
  return profileId ? { profileId } : {};
}

export function startChat(
  args: StartArgs & {
    workspaceId: string;
    tabId: string;
    cwd: string;
    profileId?: string;
    instructions?: string;
    usageOnly?: boolean;
  },
) {
  return ipcCallResult("chat", "start", args).then(unwrapIpcResult);
}

export function forkCut(fork: ForkPoint): HistoryCut | undefined {
  return fork.at !== undefined ? { upTo: fork.at } : undefined;
}

export function rewindOf(response: Record<string, unknown>): RewindPreview {
  const files = Array.isArray(response.filesChanged) ? response.filesChanged : [];
  return {
    canRewind: response.canRewind === true,
    ...(typeof response.error === "string" ? { error: response.error } : {}),
    filesChanged: files.filter((f): f is string => typeof f === "string"),
    insertions: typeof response.insertions === "number" ? response.insertions : 0,
    deletions: typeof response.deletions === "number" ? response.deletions : 0,
  };
}

export function openSignInPage(url: string): void {
  if (/^https?:\/\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer");
}

export function signInPageOf(body: unknown): { authUrl?: string; back: boolean } {
  const reply = body as
    | { authUrl?: unknown; callbackExpected?: unknown; callbackPort?: unknown }
    | undefined;
  const authUrl = typeof reply?.authUrl === "string" ? reply.authUrl : undefined;
  if (!authUrl) return { back: false };
  return {
    authUrl,
    back: !(reply?.callbackExpected === false || typeof reply?.callbackPort === "number"),
  };
}

export function userMessageOf(
  text: string,
  images: readonly ImageBlock[],
  now = false,
  id: string = crypto.randomUUID(),
): Record<string, unknown> {
  const content =
    images.length === 0
      ? text
      : [
          ...images.map((image) => ({
            type: "image",
            source: { type: "base64", media_type: image.mediaType, data: image.data },
          })),
          ...(text ? [{ type: "text", text }] : []),
        ];
  return {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    session_id: "",
    uuid: id,
    ...(now ? { priority: "now", origin: { kind: "human" } } : {}),
  };
}
