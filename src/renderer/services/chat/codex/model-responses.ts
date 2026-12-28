import { noteTurnActivity, type TaskInfo } from "../model";
import { clearInterrupt } from "../model-draft";
import { pushNotice } from "../notices";
import { num, rec, str } from "../values";
import { collaborationPresetsOf } from "./collaboration";
import {
  appendCodexForkPage,
  codexForkPrefix,
  codexForkSourceStatus,
  codexTurnIds,
  emptyCodexForkPages,
  validCodexFork,
} from "./history";
import {
  type CodexDraft,
  type CodexModel,
  nextThreadModel,
  QUIET_REQUESTS,
  type Rec,
} from "./model";
import { goalCleared, goalTold } from "./model-goal";
import { applyHistoryPage, codexHistoryFailed } from "./model-history";
import { enterTurn, takeUser } from "./model-items";
import { accountOf, codexModelsOf, rateLimitsOf, userInputOf } from "./model-requests";
import {
  applyAgentTranscript,
  applyCollaboration,
  applyThread,
  confirmedModeOf,
  modeOf,
  rememberCollaborationEffort,
} from "./model-threads";
import { matchesProfileForkSettings } from "./profile-fork";

export function applyResponse(
  draft: CodexDraft,
  key: string,
  message: Rec,
  seq: number,
  at: number | undefined,
): void {
  const m = draft.next;
  const sent = m.outgoing[key];
  if (!sent) return;
  const { [key]: _done, ...rest } = m.outgoing;
  m.outgoing = rest;
  const error = rec(message.error);
  if (error) {
    if (sent.subtype === "turn/interrupt") clearInterrupt(m, key);
    if (
      sent.request.threadId === m.forkSource?.threadId &&
      (sent.subtype === "thread/turns/list" ||
        sent.subtype === "thread/fork" ||
        (sent.subtype === "thread/read" && sent.request.includeTurns === false))
    ) {
      m.forkSource = undefined;
    }
    if (sent.subtype === "thread/turns/list") codexHistoryFailed(m, sent.request);
    if (QUIET_REQUESTS.has(sent.subtype)) return;
    if (sent.subtype === "turn/start" || sent.subtype === "turn/steer") {
      const clientId = str(sent.request.clientUserMessageId);
      const index = m.items.findIndex(
        (item) => item.kind === "user" && item.state === "sent" && item.key === `u-${clientId}`,
      );
      if (clientId && index >= 0) draft.removeItem(index);
      if (sent.subtype === "turn/steer") return;
    }
    if (sent.subtype === "thread/resume") {
      if (!m.items.some((i) => i.kind !== "notice")) return;
      pushNotice(draft, {
        key: `n${seq}`,
        code: "not_resumed",
        detail: str(error.message),
        at,
      });
      return;
    }
    if (
      sent.subtype === "turn/start" ||
      (sent.subtype === "thread/compact/start" && m.turn?.status === "compacting" && !m.turnId)
    ) {
      m.running = false;
      m.turn = null;
      clearInterrupt(m);
    }
    const detail = str(error.message) ?? sent.subtype;
    pushNotice(draft, { key: `n${seq}`, code: "error", detail, at });
    return;
  }
  const result = rec(message.result) ?? {};
  switch (sent.subtype) {
    case "initialize":
      m.collaborationMode = undefined;
      m.collaborationSettings = undefined;
      m.collaborationPresets = undefined;
      m.appServerVersion = str(result.userAgent)?.match(/^[^/]+\/([\d.]+)\b/)?.[1];
      return;
    case "thread/start":
    case "thread/resume": {
      if (sent.request.ephemeral === true) return;
      const intended = sent.subtype === "thread/resume" ? str(sent.request.threadId) : undefined;
      if (intended && str(rec(result.thread)?.id) !== intended) return;
      applyThread(draft, result, seq);
      return;
    }
    case "thread/list":
      if (
        typeof sent.request.parentThreadId === "string" &&
        sent.request.parentThreadId === m.threadId &&
        Array.isArray(result.data)
      ) {
        for (const raw of result.data) {
          const child = rec(raw);
          const id = str(child?.id);
          if (child && id && id !== m.threadId && parentThreadOf(child) === m.threadId) {
            applyNativeAgent(m, id, child, undefined, undefined, at);
          }
        }
      }
      return;
    case "thread/read": {
      const thread = rec(result.thread);
      const id = str(thread?.id);
      if (
        id &&
        thread &&
        id === sent.request.threadId &&
        sent.request.includeTurns === true &&
        m.tasks[id]?.type === "codex_subagent"
      ) {
        applyNativeAgent(m, id, thread, undefined, undefined, at);
        applyAgentTranscript(draft, id, thread, seq);
      } else if (
        id &&
        thread &&
        id === sent.request.threadId &&
        sent.request.includeTurns === false &&
        id !== m.threadId &&
        m.tasks[id]?.type === "codex_subagent"
      ) {
        applyNativeAgent(m, id, thread, undefined, undefined, at);
      } else if (
        sent.request.includeTurns === false &&
        (!m.threadId || sent.request.threadId === m.threadId)
      ) {
        const sourceId = str(sent.request.threadId);
        const status = sourceId && codexForkSourceStatus(sourceId, result);
        m.forkSource =
          sourceId && status && status !== "active"
            ? { threadId: sourceId, pages: emptyCodexForkPages() }
            : undefined;
      } else if (
        id &&
        id === sent.request.threadId &&
        sent.request.includeTurns === true &&
        (!m.threadId || id === m.threadId)
      ) {
        const turns = codexTurnIds(thread);
        m.forkSource = turns && { threadId: id, legacyTurns: turns };
      }
      return;
    }
    case "thread/turns/list": {
      if (applyHistoryPage(draft, sent.request, result, seq, at)) return;
      const source = m.forkSource;
      if (
        source &&
        "pages" in source &&
        source.threadId === sent.request.threadId &&
        sent.request.sortDirection === "asc" &&
        sent.request.itemsView === "notLoaded"
      ) {
        const pages = appendCodexForkPage(source.pages, sent.request.cursor, result);
        m.forkSource = pages && { threadId: source.threadId, pages };
      }
      return;
    }
    case "thread/fork": {
      const threadId = str(sent.request.threadId);
      if (!threadId) return;
      const fork = {
        threadId,
        beforeTurnId: str(sent.request.beforeTurnId),
        lastTurnId: str(sent.request.lastTurnId),
      };
      const source = m.forkSource;
      m.forkSource = undefined;
      if (
        !matchesProfileForkSettings(sent.request, result) ||
        (typeof sent.request.modelProvider === "string" &&
          result.modelProvider !== sent.request.modelProvider) ||
        !validCodexFork(
          fork,
          result,
          sent.request.excludeTurns === true,
          codexForkPrefix(
            fork,
            source?.threadId === threadId
              ? "pages" in source
                ? source.pages.turns
                : source.legacyTurns
              : undefined,
          ),
        )
      )
        return;
      if (m.threadId === threadId && typeof sent.request.modelProvider !== "string") {
        const fresh = nextThreadModel(m);
        Object.assign(m, fresh, {
          process: m.process,
          outgoing: m.outgoing,
          originals: m.originals,
          permissionMode: m.permissionMode,
          cwd: m.cwd,
          threadId: undefined,
          threadName: undefined,
          threadGoal: undefined,
          turnId: undefined,
          tokens: undefined,
          lastResult: undefined,
          reviewTurn: undefined,
          nativeTranscripts: undefined,
          plan: undefined,
          interrupting: false,
          interruptRequestId: undefined,
        });
      }
      applyThread(draft, result, seq);
      return;
    }
    case "turn/start":
    case "turn/steer": {
      const turnId = str(rec(result.turn)?.id) ?? str(result.turnId);
      if (sent.subtype === "turn/start") {
        if (turnId && m.running) enterTurn(m, turnId);
        if (sent.request.threadId === m.threadId) {
          if (sent.request.sandboxPolicy !== undefined) {
            m.sandboxMode = modeOf(sent.request.sandboxPolicy) ?? null;
            m.confirmedPermissionMode = confirmedModeOf(
              sent.request.sandboxPolicy,
              sent.request.approvalPolicy,
            );
          }
          rememberCollaborationEffort(m, sent.request.effort);
        }
      } else if (m.running && (turnId ?? sent.request.expectedTurnId) === m.turnId) {
        noteTurnActivity(m, at);
      }
      const clientId = str(sent.request.clientUserMessageId);
      if (clientId) {
        const key = `u-${clientId}`;
        const found = takeUser(draft, key, undefined, turnId);
        if (!found && clientId.startsWith("peer-")) {
          const { text, images } = userInputOf(sent.request.input);
          draft.push({ kind: "user", key, text, images, state: "taken", turnId, at });
        }
      }
      return;
    }
    case "collaborationMode/list":
      m.collaborationPresets = collaborationPresetsOf(result.data);
      return;
    case "thread/settings/update":
      if (sent.request.threadId === m.threadId) {
        if (sent.request.collaborationMode) applyCollaboration(m, sent.request.collaborationMode);
        else rememberCollaborationEffort(m, sent.request.effort);
      }
      return;
    case "model/list":
      m.init = { commands: [], models: codexModelsOf(result.data), remoteControl: false };
      return;
    case "account/read":
      m.account = accountOf(result.account);
      m.signedOut = m.account === null && result.requiresOpenaiAuth === true;
      return;
    case "account/rateLimits/read":
      m.rateLimits = rateLimitsOf(result.rateLimits) ?? m.rateLimits;
      return;
    case "thread/goal/get":
    case "thread/goal/set":
      if (!sent.request.threadId || sent.request.threadId === m.threadId) {
        goalTold(draft, result.goal, seq, at, sent.subtype === "thread/goal/set");
      }
      return;
    case "thread/goal/clear":
      if (!sent.request.threadId || sent.request.threadId === m.threadId) {
        if (result.cleared === false) m.threadGoal = null;
        else goalCleared(draft, seq, at);
      }
      return;
  }
}

function parentThreadOf(thread: Rec): string | undefined {
  const spawn = rec(rec(rec(thread.source)?.subAgent)?.thread_spawn);
  return str(thread.parentThreadId) ?? str(spawn?.parent_thread_id);
}

function nativeTurnEnd(status: unknown): string | undefined {
  switch (status) {
    case "completed":
    case "failed":
      return status;
    case "interrupted":
      return "stopped";
  }
}

export const THREAD_STATUS_CHANGED = "thread/status/changed";

export function isThreadStatusChanged(method: string | undefined): boolean {
  return method === THREAD_STATUS_CHANGED || method === "thread/statusChanged";
}

export function applyNativeAgentNotification(
  m: CodexModel,
  id: string,
  method: string,
  params: Rec,
  at: number | undefined,
): void {
  const task = m.tasks[id];
  if (task?.type !== "codex_subagent") return;
  if (isThreadStatusChanged(method)) {
    if (!["active", "idle", "systemError"].includes(String(rec(params.status)?.type))) return;
    applyNativeAgent(m, id, { status: params.status }, undefined, undefined, at);
    return;
  }
  let status: string | undefined;
  switch (method) {
    case "thread/closed":
      if (task.status === "running") status = "stopped";
      break;
    case "turn/started":
      status = "running";
      break;
    case "turn/completed":
      status = nativeTurnEnd(rec(params.turn)?.status);
      break;
  }
  if (status) applyNativeAgent(m, id, {}, status, undefined, at);
}

export function applyNativeAgent(
  m: CodexModel,
  id: string,
  metadata: Rec = {},
  status?: string,
  prompt?: string,
  at?: number,
): void {
  const before = m.tasks[id];
  const kind = str(rec(metadata.status)?.type);
  const lastTurn = Array.isArray(metadata.turns) ? rec(metadata.turns.at(-1)) : undefined;
  const previous = before?.status;
  const nextStatus =
    status ??
    (kind === "active"
      ? "running"
      : kind === "systemError"
        ? "failed"
        : (nativeTurnEnd(lastTurn?.status) ??
          (kind === "idle" && (!previous || previous === "running") ? "completed" : previous) ??
          "stopped"));
  const next: TaskInfo = {
    ...before,
    taskId: id,
    toolUseId: id,
    type: "codex_subagent",
    description:
      str(metadata.agentNickname) || str(metadata.name) || before?.description || prompt || id,
    subagentType: str(metadata.agentRole) ?? before?.subagentType,
    status: nextStatus,
    prompt: before?.prompt ?? (prompt || str(metadata.preview) || undefined),
    startedAt:
      num(metadata.createdAt) === undefined
        ? (before?.startedAt ?? (nextStatus === "running" ? at : undefined))
        : Number(metadata.createdAt) * 1000,
    endedAt: nextStatus === "running" ? undefined : (before?.endedAt ?? at),
  };
  m.tasks = { ...m.tasks, [id]: next };
}
