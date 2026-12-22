import { codexErrorStatus, codexRetryCount, codexTurnFailure, retryReasonOf } from "../api-errors";
import { noteTurnActivity, type ToolCall } from "../model";
import {
  clearInterrupt,
  finishSubmittedTurn,
  num,
  rec,
  stopRunningTools,
  str,
} from "../model-draft";
import { commandLabel, WAITED_CALL_DELAY_MS } from "../running";
import { type CodexDraft, type CodexModel, idKey, MAX_LIVE_OUTPUT, type Rec } from "./model";
import { goalCleared, goalTold } from "./model-goal";
import { appendText, applyItem, enterTurn, outputResult } from "./model-items";
import { mergeRateLimits } from "./model-requests";
import { applyNativeAgentNotification } from "./model-responses";
import {
  applyCollaboration,
  applySettings,
  confirmedModeOf,
  markHistoryBoundary,
  modeOf,
  OWN_THREAD_ONLY,
} from "./model-threads";

export function applyNotification(
  draft: CodexDraft,
  method: string,
  params: Rec,
  seq: number,
  at: number | undefined,
): void {
  const m = draft.next;
  const keySeq = (m.logSeqOffset ?? 0) + seq;
  const tag = String(keySeq);
  const threadId = str(params.threadId);
  const another = threadId && m.threadId && threadId !== m.threadId;
  if (another) {
    applyNativeAgentNotification(m, threadId, method, params, at);
    if (!method.startsWith("thread/") || OWN_THREAD_ONLY.has(method)) return;
  }
  if (
    threadId &&
    !m.threadId &&
    Object.values(m.outgoing).some(({ subtype }) => subtype === "thread/fork")
  )
    return;
  switch (method) {
    case "turn/started": {
      const turnId = str(rec(params.turn)?.id);
      if (turnId) enterTurn(m, turnId);
      if (!m.running) {
        m.running = true;
        m.turn = { id: turnId, startedAt: at, outputTokens: 0, thinkingTokens: 0 };
      }
      noteTurnActivity(m, at);
      return;
    }
    case "turn/completed":
      applyTurnCompleted(draft, rec(params.turn) ?? {}, keySeq, at);
      return;
    case "item/started":
    case "item/completed": {
      const item = rec(params.item);
      const turnId = str(params.turnId) ?? m.turnId ?? "";
      if (item) {
        const completed = method === "item/completed";
        const phase = completed ? "completed" : "started";
        const toolRan =
          item.type === "commandExecution"
            ? applyCommandEvent(draft, turnId, item, phase, tag, at)
            : applyItem(draft, turnId, item, phase, tag, num(item.startedAtMs) ?? at);
        if (m.running && turnId === m.turnId) {
          noteTurnActivity(m, at);
          if (item.type !== "userMessage") clearRetry(m);
          if (completed && toolRan && m.permissions.length === 0) {
            m.toolCompletedSeq = seq;
          }
        }
      }
      return;
    }
    case "item/agentMessage/delta":
    case "item/plan/delta": {
      const delta = str(params.delta);
      const itemId = str(params.itemId);
      if (!delta || !itemId) return;
      appendText(draft, itemId, "text", delta, str(params.turnId) ?? m.turnId ?? "", tag, at);
      if (!params.turnId || params.turnId === m.turnId) {
        noteTurnActivity(m, at);
        clearRetry(m);
      }
      if (m.turn) {
        m.turn = { ...m.turn, outputTokens: m.turn.outputTokens + Math.ceil(delta.length / 4) };
      }
      return;
    }
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/textDelta": {
      const delta = str(params.delta);
      const itemId = str(params.itemId);
      if (!delta || !itemId) return;
      appendText(draft, itemId, "thinking", delta, str(params.turnId) ?? m.turnId ?? "", tag, at);
      if (!params.turnId || params.turnId === m.turnId) {
        noteTurnActivity(m, at);
        clearRetry(m);
      }
      if (m.turn) {
        const thinkingTokens = m.turn.thinkingTokens + Math.ceil(delta.length / 4);
        m.turn = { ...m.turn, thinkingTokens };
      }
      return;
    }
    case "item/reasoning/summaryPartAdded": {
      const itemId = str(params.itemId);
      if (itemId && m.blocks[itemId]) appendText(draft, itemId, "thinking", "\n\n", "", tag, at);
      if (!params.turnId || params.turnId === m.turnId) noteTurnActivity(m, at);
      return;
    }
    case "item/commandExecution/outputDelta": {
      const delta = str(params.delta);
      const itemId = str(params.itemId);
      if (!delta || !itemId || !m.tools[itemId]) return;
      draft.setTool(itemId, (t) => {
        const tool = t as ToolCall;
        const text = `${tool.result?.text ?? ""}${delta}`.slice(-MAX_LIVE_OUTPUT);
        return { ...tool, result: outputResult(text, false) };
      });
      return;
    }
    case "item/fileChange/patchUpdated": {
      const itemId = str(params.itemId);
      if (!itemId || !Array.isArray(params.changes)) return;
      const turnId = str(params.turnId) ?? m.turnId ?? "";
      const item = {
        type: "fileChange",
        id: itemId,
        changes: params.changes,
        status: "inProgress",
      };
      applyItem(draft, turnId, item, "started", tag, at);
      return;
    }
    case "turn/plan/updated":
      if (Array.isArray(params.plan)) {
        m.plan = params.plan.flatMap<NonNullable<CodexModel["plan"]>[number]>((raw) => {
          const step = rec(raw);
          const content = str(step?.step);
          if (!content) return [];
          switch (step?.status) {
            case "pending":
            case "completed":
              return [{ content, status: step.status }];
            case "inProgress":
              return [{ content, status: "in_progress" }];
            default:
              return [];
          }
        });
      }
      return;
    case "mcpServer/startupStatus/updated": {
      const name = str(params.name);
      const status = str(params.status);
      if (name && status && m.mcpServers?.some((server) => server.name === name)) {
        m.mcpServers = m.mcpServers.map((server) =>
          server.name === name
            ? {
                ...server,
                status: status === "ready" ? "connected" : status,
                ...(status === "ready" ? { needsLogin: false } : {}),
              }
            : server,
        );
      }
      return;
    }
    case "mcpServer/oauthLogin/completed": {
      const name = str(params.name);
      const error = str(params.error);
      if (name && typeof params.success === "boolean") {
        m.mcpLogin = { seq, name, success: params.success, ...(error ? { error } : {}) };
      }
      return;
    }
    case "thread/started":
      return;
    case "thread/name/updated":
      if (!params.threadId || params.threadId === m.threadId) {
        m.threadName = str(params.threadName) ?? m.threadName;
      }
      return;
    case "thread/settings/updated": {
      const settings = rec(params.threadSettings);
      if (settings && (!params.threadId || params.threadId === m.threadId)) {
        applySettings(m, {
          model: settings.model,
          serviceTier: settings.serviceTier,
          effort: settings.effort,
          sandbox: settings.sandboxPolicy,
        });
        if (settings.sandboxPolicy !== undefined) {
          m.sandboxMode = modeOf(settings.sandboxPolicy) ?? null;
          m.confirmedPermissionMode = confirmedModeOf(
            settings.sandboxPolicy,
            settings.approvalPolicy,
          );
        } else if (
          settings.approvalPolicy !== undefined &&
          settings.approvalPolicy !== "never" &&
          m.confirmedPermissionMode === "fullAccess"
        ) {
          m.confirmedPermissionMode = undefined;
        }
        applyCollaboration(m, settings.collaborationMode);
      }
      return;
    }
    case "thread/tokenUsage/updated": {
      const usage = rec(params.tokenUsage);
      const used = num(rec(usage?.last)?.totalTokens);
      if (used !== undefined) m.tokens = { used, window: num(usage?.modelContextWindow) };
      return;
    }
    case "thread/compacted":
      if (m.turn?.status === "compacting" && !m.turnId) {
        m.running = false;
        m.turn = null;
      }
      pushCompacted(draft, `n${keySeq}`, at);
      return;
    case "thread/goal/updated":
      goalTold(draft, params.goal, keySeq, at);
      return;
    case "thread/goal/cleared":
      goalCleared(draft, keySeq, at);
      return;
    case "model/rerouted":
      m.model = str(params.toModel) ?? m.model;
      return;
    case "account/rateLimits/updated":
      m.rateLimits = mergeRateLimits(m.rateLimits, params.rateLimits);
      return;
    case "account/updated": {
      const mode = str(params.authMode);
      m.account = mode ? { type: mode } : null;
      if (mode) m.signedOut = false;
      return;
    }
    case "error": {
      const error = rec(params.error);
      if (params.willRetry === true) {
        if (m.turn) {
          const told = codexRetryCount(str(error?.message));
          const status = codexErrorStatus(error?.codexErrorInfo);
          m.turn = {
            ...m.turn,
            retry: {
              attempt: told?.attempt ?? (m.turn.retry?.attempt ?? 0) + 1,
              ...(told ? { maxRetries: told.max } : {}),
              ...(at === undefined ? {} : { at }),
              ...(status === undefined ? {} : { status }),
              reason: retryReasonOf(status),
            },
          };
        }
        return;
      }
      pushError(draft, str(error?.message) ?? "error", `n${keySeq}`, at);
      return;
    }
    case "serverRequest/resolved": {
      const key = idKey(params.requestId);
      if (!key) return;
      if (m.requests[key]) {
        const { [key]: _resolved, ...rest } = m.requests;
        m.requests = rest;
        noteTurnActivity(m, at);
      }
      m.permissions = m.permissions.filter((p) => p.requestId !== key);
      return;
    }
  }
}

function applyTurnCompleted(draft: CodexDraft, turn: Rec, seq: number, at: number | undefined) {
  const m = draft.next;
  const status = str(turn.status) ?? "completed";
  if (status === "inProgress") return;
  const turnId = str(turn.id);
  if (turnId) {
    for (const raw of Array.isArray(turn.items) ? turn.items : []) {
      const item = rec(raw);
      const id = str(item?.id);
      if (
        item?.type === "commandExecution" &&
        id &&
        m.liveCommands?.[id]?.turnId === turnId &&
        (item.status === "completed" || item.status === "failed" || item.status === "declined")
      ) {
        applyCommandEvent(draft, turnId, item, "completed", String(seq), at);
      } else if (
        item?.type === "fileChange" &&
        (item.status === "completed" || item.status === "failed" || item.status === "declined")
      ) {
        applyItem(draft, turnId, item, "completed", `${seq}.${id}`, at);
      }
    }
    settleCommands(draft, at, turnId);
  }
  const sawTurnStart = turnId && turnId === m.turnId;
  m.running = false;
  m.turn = null;
  m.streaming = null;
  clearInterrupt(m);
  m.toolCompletedSeq = undefined;
  if (!turnId || turnId === m.turnId) m.turnId = undefined;
  const ended = Object.entries(m.requests).filter(([, r]) => r.params.turnId === turnId);
  if (turnId && ended.length > 0) {
    const keys = new Set(ended.map(([key]) => key));
    m.requests = Object.fromEntries(Object.entries(m.requests).filter(([key]) => !keys.has(key)));
    m.permissions = m.permissions.filter((p) => !keys.has(p.requestId));
  }
  if (sawTurnStart) markHistoryBoundary(draft, turnId, status === "completed");
  const apiFailure = status === "failed" ? codexTurnFailure(turn.error) : undefined;
  m.lastResult = {
    subtype: status,
    isError: status === "failed",
    ...(turnId ? { turnId } : {}),
    durationMs: num(turn.durationMs),
    at,
    ...(apiFailure ? { failure: apiFailure } : {}),
  };
  const failure = status === "failed" ? (str(rec(turn.error)?.message) ?? "failed") : undefined;
  finishSubmittedTurn(draft, turnId, failure);
  if (status === "interrupted" || status === "failed") {
    stopRunningTools(draft, (tool) => !tool.parentToolUseId && !m.liveCommands?.[tool.id]);
  }
  if (status === "interrupted") {
    draft.push({ kind: "notice", key: `n${seq}`, code: "interrupted", at });
  } else if (status === "failed") {
    pushError(draft, failure ?? "failed", `n${seq}`, at);
  }
}

function setCommandJob(
  m: CodexModel,
  id: string,
  status: string,
  startedAt: number | undefined,
  endedAt?: number,
  durationMs?: number,
): void {
  const tool = m.tools[id];
  if (!tool) return;
  const taskId = `codex-command:${id}`;
  const elapsed =
    startedAt !== undefined && endedAt !== undefined ? endedAt - startedAt : durationMs;
  if (
    !m.tasks[taskId] &&
    status !== "running" &&
    elapsed !== undefined &&
    elapsed < WAITED_CALL_DELAY_MS
  )
    return;
  m.tasks = {
    ...m.tasks,
    [taskId]: {
      taskId,
      type: "local_bash",
      toolUseId: id,
      description: commandLabel(tool),
      status,
      startedAt,
      endedAt,
    },
  };
}

function forgetCommand(m: CodexModel, id: string): void {
  const { [id]: _command, ...rest } = m.liveCommands ?? {};
  m.liveCommands = Object.keys(rest).length > 0 ? rest : undefined;
}

function applyCommandEvent(
  draft: CodexDraft,
  turnId: string,
  item: Rec,
  phase: "started" | "completed",
  tag: string,
  at: number | undefined,
): boolean | undefined {
  const m = draft.next;
  const id = str(item.id);
  if (!id) return;
  const live = m.liveCommands?.[id];
  const job = m.tasks[`codex-command:${id}`];
  if (live && phase === "completed" && live.turnId !== turnId) return;
  const when = num(item.startedAtMs) ?? at;
  const canContinue =
    live?.canContinue === true ||
    str(item.processId) !== undefined ||
    item.source === "unifiedExecStartup" ||
    item.source === "unifiedExecInteraction";
  const stillRunning =
    canContinue && item.status === "inProgress" && num(item.exitCode) === undefined;
  const toolRan = applyItem(draft, turnId, item, stillRunning ? "started" : phase, tag, when);
  const tool = m.tools[id];
  if (!tool) return toolRan;
  if (tool.status === "running") {
    const command = { turnId, startedAt: live?.startedAt ?? when, canContinue };
    m.liveCommands = { ...m.liveCommands, [id]: command };
    if (job?.status === "running") markCommandBackground(draft, tool);
    return false;
  }
  if (live || job) {
    const status =
      tool.status === "done" ? "completed" : tool.status === "error" ? "failed" : "stopped";
    setCommandJob(
      m,
      id,
      status,
      live?.startedAt ?? job?.startedAt,
      num(item.completedAtMs) ?? at,
      num(item.durationMs),
    );
    if (live) forgetCommand(m, id);
  }
  return toolRan;
}

function markCommandBackground(draft: CodexDraft, tool: ToolCall): void {
  draft.setTool(tool.id, () => ({
    ...tool,
    input: { ...rec(tool.input), run_in_background: true },
  }));
}

export function settleCommands(draft: CodexDraft, at: number | undefined, turnId?: string): void {
  const m = draft.next;
  for (const [id, command] of Object.entries(m.liveCommands ?? {})) {
    if (turnId !== undefined && command.turnId !== turnId) continue;
    const tool = m.tools[id];
    if (turnId !== undefined && command.canContinue && tool?.status === "running") {
      markCommandBackground(draft, tool);
      setCommandJob(m, id, "running", command.startedAt);
      continue;
    }
    if (tool?.status === "running") draft.setTool(id, () => ({ ...tool, status: "stopped" }));
    setCommandJob(m, id, "stopped", command.startedAt, at);
    forgetCommand(m, id);
  }
}

function clearRetry(m: CodexModel): void {
  if (m.turn?.retry) m.turn = { ...m.turn, retry: undefined };
}

function pushError(draft: CodexDraft, detail: string, key: string, at: number | undefined) {
  const last = draft.next.items.at(-1);
  if (last?.kind === "notice" && last.code === "error" && last.detail === detail) return;
  draft.push({ kind: "notice", key, code: "error", detail, at });
}

export function pushCompacted(draft: CodexDraft, key: string, at: number | undefined) {
  const last = draft.next.items.at(-1);
  if (last?.kind === "notice" && last.code === "compacted") return;
  draft.push({ kind: "notice", key, code: "compacted", at });
}
