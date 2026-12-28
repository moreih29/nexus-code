import type { CodexGoal } from "../goal";
import {
  type ChatItem,
  type ChatLine,
  type ChatModel,
  emptyModel,
  noteTurnActivity,
  type ToolCall,
} from "../model";
import { applySys, Draft, stopRunningTasks, stopRunningTools } from "../model-draft";
import { rec, str } from "../values";
import type {
  CodexCollaborationMode,
  CodexCollaborationSettings,
  collaborationPresetsOf,
} from "./collaboration";
import type { CodexMcpServer } from "./commands";
import type { CodexForkPages } from "./history";
import {
  type CodexHistory,
  codexHistoryRequested,
  forgetPendingCodexHistory,
} from "./model-history";
import { applyNotification, settleCommands } from "./model-notifications";
import { applyServerRequest, toolIdsOf, userInputOf } from "./model-requests";
import { applyResponse } from "./model-responses";
import { applySettings } from "./model-threads";
import { pushTypedCommand } from "./model-typed";

export { codexItemTools } from "./model-items";
export {
  codexModelsOf,
  hunksOf,
  mergeRateLimits,
  originalsFor,
  rateLimitsOf,
  shellName,
  shownCommand,
  shownUserText,
} from "./model-requests";
export { isThreadStatusChanged, THREAD_STATUS_CHANGED } from "./model-responses";
export { codexThreadItems, codexThreadModel, modeOf } from "./model-threads";

export type Rec = Record<string, unknown>;

export type CodexMode = "readOnly" | "auto" | "fullAccess";

export const CODEX_MODES: readonly CodexMode[] = ["readOnly", "auto", "fullAccess"];

export interface CodexLimitWindow {
  usedPercent: number;
  windowMins?: number;
  resetsAt?: number;
}

export interface CodexRateLimits {
  limitId?: string;
  primary?: CodexLimitWindow;
  secondary?: CodexLimitWindow;
}

export interface CodexServerRequest {
  method: string;
  params: Rec;
}

interface LiveCommand {
  turnId: string;
  startedAt?: number;
  canContinue: boolean;
}

export interface CodexModel extends ChatModel {
  logSeqOffset?: number;
  sandboxMode?: CodexMode | null;
  threadId?: string;
  appServerVersion?: string;
  canonicalCwd?: string;
  forkSource?:
    | { threadId: string; legacyTurns: string[] }
    | { threadId: string; pages: CodexForkPages };
  history?: CodexHistory;
  nativeTranscripts?: Record<string, ChatItem[]>;
  turnId?: string;
  toolCompletedSeq?: number;
  liveCommands?: Record<string, LiveCommand>;
  account?: { type: string } | null;
  signedOut?: boolean;
  tokens?: { used: number; window?: number };
  rateLimits?: CodexRateLimits;
  plan?: { content: string; status: "pending" | "in_progress" | "completed" }[];
  mcpServers?: CodexMcpServer[];
  mcpLogin?: { seq: number; name: string; success: boolean; error?: string };
  threadName?: string;
  serviceTier?: string | null;
  collaborationPresets?: ReturnType<typeof collaborationPresetsOf>;
  collaborationMode?: CodexCollaborationMode;
  collaborationSettings?: Partial<Record<CodexCollaborationMode, CodexCollaborationSettings>>;
  reviewTurn?: string;
  threadGoal?: CodexGoal | null;
  blocks: Record<string, { key: string; index: number }>;
  requests: Record<string, CodexServerRequest>;
  originals: Record<string, string | null>;
}

export function emptyCodexModel(): CodexModel {
  return { ...emptyModel(), blocks: {}, requests: {}, originals: {} };
}

export function loseCodexLog(prev: CodexModel): CodexModel {
  const draft = new Draft<CodexModel>({
    ...prev,
    logSeqOffset: (prev.logSeqOffset ?? 0) + prev.lastSeq,
    lastSeq: 0,
    process: "exited",
    running: false,
    turn: null,
    turnId: undefined,
    toolCompletedSeq: undefined,
    interrupting: false,
    interruptRequestId: undefined,
    streaming: null,
    permissions: [],
    requests: {},
    outgoing: {},
    blocks: {},
    forkSource: undefined,
    reviewTurn: undefined,
    mcpServers: undefined,
    mcpLogin: undefined,
  });
  forgetPendingCodexHistory(draft.next);
  settleCommands(draft, undefined);
  stopRunningTools(draft);
  stopRunningTasks(draft, undefined);
  return draft.next;
}

export function nextThreadModel(prev: CodexModel): CodexModel {
  const {
    lastSeq,
    init,
    version,
    appServerVersion,
    canonicalCwd,
    account,
    signedOut,
    rateLimits,
    collaborationPresets,
  } = prev;
  return {
    ...emptyCodexModel(),
    lastSeq,
    init,
    version,
    appServerVersion,
    canonicalCwd,
    collaborationPresets,
    account,
    signedOut,
    rateLimits,
  };
}

export function withAskedCompaction(model: CodexModel, askedAt: number | undefined): CodexModel {
  if (askedAt === undefined || model.running) return model;
  return {
    ...model,
    running: true,
    turn: { startedAt: askedAt, outputTokens: 0, thinkingTokens: 0, status: "compacting" },
  };
}

export function idKey(id: unknown): string | null {
  return typeof id === "string" || typeof id === "number" ? JSON.stringify(id) : null;
}

export const REPLY_TOO_LONG = "a reply from Codex was too long to read";

function sentKey(m: CodexModel, id: unknown): string | undefined {
  const key = idKey(id);
  return key && m.outgoing[key] ? key : undefined;
}

export const QUIET_REQUESTS = new Set([
  "model/list",
  "account/read",
  "account/rateLimits/read",
  "fuzzyFileSearch",
  "thread/goal/get",
  "thread/list",
  "thread/read",
  "thread/turns/list",
  "thread/fork",
  "thread/delete",
  "thread/unsubscribe",
  "mcpServerStatus/list",
  "mcpServer/oauth/login",
  "config/mcpServer/reload",
  "config/read",
  "configRequirements/read",
  "collaborationMode/list",
  "thread/unsubscribe",
  "config/batchWrite",
]);

export const MAX_LIVE_OUTPUT = 100_000;

export function applyCodexLine(
  prev: CodexModel,
  line: ChatLine,
  now: number = Date.now(),
  installedVersion?: string | null,
): CodexModel {
  if (line.seq <= prev.lastSeq) return prev;
  const draft = Object.assign(new Draft(prev), { installedVersion });
  draft.next.lastSeq = line.seq;
  const message = rec(line.message);
  if (!message) return draft.next;
  const at = line.at ?? (line.replay ? undefined : now);
  const keySeq = (prev.logSeqOffset ?? 0) + line.seq;
  if (line.dir === "sys" && message.event === "snapshot") {
    const path = str(message.path);
    const before = message.before;
    if (path && (typeof before === "string" || before === null)) {
      draft.next.originals = { ...draft.next.originals, [path]: before };
    }
  } else if (line.dir === "sys" && message.event === "dropped" && sentKey(draft.next, message.id)) {
    applyResponse(
      draft,
      sentKey(draft.next, message.id) as string,
      { error: { message: REPLY_TOO_LONG } },
      keySeq,
      at,
    );
  } else if (line.dir === "sys") {
    if (message.event === "exit" || message.event === "start") settleCommands(draft, at);
    applySys(draft, message, keySeq, at);
    if (message.event === "start") {
      draft.next.canonicalCwd = str(message.canonicalCwd);
      if (message.connectionChanged === true) {
        draft.next.tokens = undefined;
        draft.next.account = undefined;
      }
    }
    if (message.event === "start" || message.event === "exit") {
      draft.next.requests = {};
      draft.next.sandboxMode = undefined;
      draft.next.blocks = {};
      draft.next.forkSource = undefined;
      forgetPendingCodexHistory(draft.next);
      draft.next.turnId = undefined;
      draft.next.toolCompletedSeq = undefined;
      draft.next.mcpServers = undefined;
      draft.next.mcpLogin = undefined;
    }
  } else if (line.dir === "in") applyIn(draft, message, keySeq, at);
  else applyOut(draft, message, line.seq, at);
  return draft.next;
}

export function applyCodexLines(
  prev: CodexModel,
  lines: readonly ChatLine[],
  now?: number,
  installedVersion?: string | null,
): CodexModel {
  let model = prev;
  for (const line of lines) model = applyCodexLine(model, line, now, installedVersion);
  return model;
}

export type CodexDraft = Draft<CodexModel> & { readonly installedVersion?: string | null };

function applyIn(draft: CodexDraft, message: Rec, seq: number, at: number | undefined): void {
  const m = draft.next;
  const key = idKey(message.id);
  const method = str(message.method);
  if (method) {
    const params = rec(message.params) ?? {};
    if (key) m.outgoing = { ...m.outgoing, [key]: { subtype: method, request: params } };
    if (key && method === "thread/turns/list") codexHistoryRequested(m, params);
    pushTypedCommand(draft, method, params, seq, at);
    switch (method) {
      case "turn/start":
      case "turn/steer": {
        const clientId = str(params.clientUserMessageId);
        if (!clientId?.startsWith("peer-")) {
          const { text, images } = userInputOf(params.input);
          draft.push({ kind: "user", key: userKey(params, seq), text, images, state: "sent", at });
        }
        if (method === "turn/start") {
          applySettings(m, {
            model: params.model,
            effort: params.effort,
            sandbox: params.sandboxPolicy,
          });
          if (!m.running) {
            m.running = true;
            m.turn = { startedAt: at, outputTokens: 0, thinkingTokens: 0 };
            noteTurnActivity(m, at);
          }
        }
        return;
      }
      case "thread/compact/start":
        if (!m.running) {
          m.running = true;
          m.turn = { startedAt: at, outputTokens: 0, thinkingTokens: 0, status: "compacting" };
          noteTurnActivity(m, at);
        }
        return;
      case "turn/interrupt":
        if (m.running && key && params.turnId === m.turnId) {
          m.interrupting = true;
          m.interruptRequestId = key;
        }
        return;
    }
    return;
  }
  if (!key || !m.requests[key]) return;
  const { [key]: request, ...rest } = m.requests;
  m.requests = rest;
  m.permissions = m.permissions.filter((p) => p.requestId !== key);
  noteTurnActivity(m, at);
  const decision = rec(message.result)?.decision;
  const itemId = str(request.params.itemId);
  if ((decision === "decline" || decision === "cancel") && itemId) {
    for (const id of toolIdsOf(m, itemId)) {
      draft.setTool(id, (t) => ({ ...(t as ToolCall), status: "denied" }));
    }
  }
}

function userKey(params: Rec, seq: number): string {
  const clientId = str(params.clientUserMessageId);
  return clientId ? `u-${clientId}` : `u${seq}`;
}

function applyOut(draft: CodexDraft, message: Rec, seq: number, at: number | undefined): void {
  const method = str(message.method);
  const key = idKey(message.id);
  const params = rec(message.params) ?? {};
  if (method && key) applyServerRequest(draft, key, method, params);
  else if (method) applyNotification(draft, method, params, seq, at);
  else if (key) applyResponse(draft, key, message, (draft.next.logSeqOffset ?? 0) + seq, at);
}
