import { claudeTurnResult } from "../../../../shared/claude/turn-result";
import { claudeTurnFailure } from "../api-errors";
import { type ClaudeGoal, goalFeedbackReason } from "../goal";
import type { ChatItem, ChatModel, MessageSource, NoticeItem, UserItem } from "../model";
import {
  clearInterrupt,
  type Draft,
  finishSubmittedTurn,
  num,
  type Rec,
  rec,
  stopRunningTools,
  str,
} from "../model-draft";
import { isCommandOutput, typedCommand } from "./stream-assistant";
import { toolResult, userContent } from "./stream-control";
import { SENDER_KINDS, time } from "./stream-model";

export function applyUserOut(
  draft: Draft,
  message: Rec,
  seq: number,
  at: number | undefined,
  live: boolean,
): void {
  const m = draft.next;
  const body = rec(message.message);
  const content = body?.content;
  const when = time(message.timestamp) ?? at;

  if (!message.parent_tool_use_id && applyGoalFeedback(draft, message, content, when)) return;

  if (message.isReplay === true) {
    const said = userContent(content).text;
    if (isCommandOutput(said)) return;
    const command = typedCommand(said);
    if (command === "/clear") return;
    const uuid = str(message.uuid);
    const sent = (item: ChatItem) => item.kind === "user" && item.state === "sent";
    let index =
      draft.matchSentInputs && uuid
        ? m.items.findIndex((item) => sent(item) && (item as UserItem).sentUuid === uuid)
        : -1;
    if (index < 0 && applyShell(draft, said, seq, when)) return;
    const other = index < 0 ? notTheUsers(message, said) : null;
    if (draft.matchSentInputs && !other && index < 0) index = m.items.findIndex(sent);
    if ((live || index >= 0) && !m.running && m.process === "running") {
      m.running = true;
      m.turn = { id: `claude-${seq}`, startedAt: when, outputTokens: 0, thinkingTokens: 0 };
    }
    if (other) {
      if (other.kind === "task") {
        if (message.fromTranscript === true) {
          pushTaskEnd(draft, taskNews(said), when, message.midTurn !== true);
        }
      } else if (other.kind === "from") {
        draft.push({
          kind: "received",
          key: `r${seq}`,
          uuid,
          from: other.from,
          text: other.text,
          at: when,
        });
      }
      return;
    }
    if (index >= 0) {
      const { queued, ...item } = m.items[index] as UserItem;
      const taken: UserItem = {
        ...item,
        state: "taken",
        uuid,
        at: item.at ?? when,
        ...(m.turn?.id ? { turnId: m.turn.id } : {}),
      };
      if (queued) {
        draft.removeItem(index);
        draft.push({ ...taken, at: when ?? item.at });
      } else {
        draft.replaceItem(index, taken);
      }
    } else {
      const { text, images } = userContent(content);
      draft.push({
        kind: "user",
        key: `u${seq}`,
        text: command ?? text,
        images,
        state: "taken",
        uuid,
        at: when,
        ...(m.turn?.id ? { turnId: m.turn.id } : {}),
      });
    }
    return;
  }

  if (!Array.isArray(content)) return;
  const structured = message.tool_use_result;
  for (const raw of content) {
    const block = rec(raw);
    if (!block) continue;
    if (block.type === "tool_result") {
      const id = str(block.tool_use_id);
      if (!id) continue;
      const result = toolResult(block, structured);
      draft.setTool(id, (prev) => ({
        id,
        name: prev?.name ?? "",
        input: prev?.input ?? {},
        parentToolUseId: prev?.parentToolUseId ?? str(message.parent_tool_use_id) ?? null,
        status:
          prev?.status === "denied"
            ? "denied"
            : prev?.status === "stopped" || (result.isError && m.interrupting)
              ? "stopped"
              : result.isError
                ? "error"
                : "done",
        result,
      }));
    } else if (block.type === "text" && !message.parent_tool_use_id) {
      const text = str(block.text) ?? "";
      if (text.startsWith("[Request interrupted")) {
        draft.push({ kind: "notice", key: `n${seq}`, code: "interrupted", at: when });
      }
    }
  }
}

export function applyResult(draft: Draft, message: Rec, seq: number, at: number | undefined): void {
  const m = draft.next;
  const { subtype, isError, terminalReason, outcome, detail } = claudeTurnResult(message);
  const turnId = m.turn?.id;
  m.running = false;
  m.turn = null;
  m.streaming = null;
  clearInterrupt(m);
  const backgroundCalls = new Set(
    Object.values(m.tasks)
      .filter(
        (task) => task.status === "running" && (task.backgrounded || task.type === "local_bash"),
      )
      .map((task) => task.toolUseId),
  );
  const background = (id: string | undefined) => {
    const tool = id ? m.tools[id] : undefined;
    return (
      id !== undefined && (backgroundCalls.has(id) || rec(tool?.input)?.run_in_background === true)
    );
  };
  m.permissions = m.permissions.filter(
    (request) => request.agentId || background(request.toolUseId),
  );
  stopRunningTools(draft, (tool) => tool.parentToolUseId === null && !background(tool.id));
  const cost = num(message.total_cost_usd);
  if (cost !== undefined) {
    m.costUsd = (m.costUsd ?? 0) - (m.processCostUsd ?? 0) + cost;
    m.processCostUsd = cost;
  }
  const failure = outcome === "error" ? claudeTurnFailure(message) : undefined;
  m.lastResult = {
    subtype,
    isError,
    ...(turnId ? { turnId } : {}),
    durationMs: num(message.duration_ms),
    numTurns: num(message.num_turns),
    costUsd: num(message.total_cost_usd),
    terminalReason,
    outcome,
    at,
    ...(outcome === "error" ? { error: detail } : {}),
    ...(failure ? { failure } : {}),
  };
  if (outcome === "error") pushErrorNotice(draft, detail, `n${seq}`, at);
  finishSubmittedTurn(draft, turnId, outcome === "error" ? detail : undefined);
}

export function isApiErrorMessage(message: Rec): boolean {
  return (
    message.is_api_error_message === true ||
    (str(message.error) !== undefined && str(rec(message.message)?.model) === "<synthetic>")
  );
}

export function takeLimitParams(m: ChatModel, message: Rec): void {
  const info = rec(rec(message.api_error_params)?.rate_limit_info);
  const status = str(info?.status);
  if (!info || !status) return;
  m.rateLimit = {
    status,
    resetsAt: num(info.resetsAt),
    rateLimitType: str(info.rateLimitType),
  };
}

export function pushErrorNotice(
  draft: Draft,
  detail: string | undefined,
  key: string,
  at: number | undefined,
): void {
  const last = draft.next.items.at(-1);
  if (last?.kind === "notice" && last.code === "error" && last.detail === detail) return;
  draft.push({ kind: "notice", key, code: "error", detail, at });
}

export function applyGoalCommand(
  draft: Draft,
  message: Rec,
  content: unknown[],
  seq: number,
  at: number | undefined,
): boolean {
  const run = rec(message.local_command_run);
  if (run?.command !== "goal") return false;
  const m = draft.next;
  const text = userContent(content).text.trim();
  const set = /^Goal set: ([\s\S]+)$/.exec(text);
  if (set) {
    const condition = str(run.args)?.trim() || set[1].trim();
    m.goal = { condition, setAt: at, status: "active", checks: [] };
    draft.push({ kind: "notice", key: `n${seq}`, code: "goal_set", detail: condition, at });
    return true;
  }
  const cleared = /^Goal cleared: ([\s\S]+)$/.exec(text);
  if (cleared) {
    m.goal = null;
    draft.push({
      kind: "notice",
      key: `n${seq}`,
      code: "goal_cleared",
      detail: cleared[1].trim(),
      at,
    });
    return true;
  }
  if (text === "No goal set") m.goal = null;
  return false;
}

type NotTheUsers =
  | { kind: "task" }
  | { kind: "from"; from: MessageSource; text: string }
  | { kind: "hidden" };

function notTheUsers(message: Rec, said: string): NotTheUsers | null {
  const origin = rec(message.origin);
  const kind = str(origin?.kind);
  const own = message.isSynthetic === true;
  if (kind === "task-notification") return { kind: "task" };
  if (!kind && /^\s*<task-notification>/.test(said) && /<task-id>/.test(said)) {
    return { kind: "task" };
  }
  if (kind && SENDER_KINDS.has(kind)) return received(kind, origin, said);
  if (own) return { kind: "hidden" };
  if (!kind || USER_KINDS.has(kind)) return null;
  return received(kind, origin, said);
}

const USER_KINDS: ReadonlySet<string> = new Set([
  "human",
  "composer",
  "remote",
  "voice-call",
  "unclassified",
]);

function received(kind: string, origin: Rec | null, said: string): NotTheUsers {
  const body = said.replace(/^\s*[^\n<]{1,160}:\n(?=\s*<[a-z])/, "");
  const wrapped = /^\s*<([a-z][\w-]*)((?:\s+[\w-]+="[^"]*")*)\s*>\n?([\s\S]*?)\n?<\/\1>\s*$/.exec(
    body,
  );
  const attr = (name: string) =>
    wrapped ? new RegExp(`\\s${name}="([^"]*)"`).exec(wrapped[2])?.[1] : undefined;
  const name =
    str(origin?.name) ??
    attr("from-name") ??
    str(origin?.server) ??
    attr("source") ??
    attr("from") ??
    str(origin?.from);
  let text = wrapped ? wrapped[3] : said;
  if (kind === "coordinator")
    text = text.replace(/^\s*The coordinator sent a message[^\n]*:\n/, "");
  return { kind: "from", from: name ? { kind, name } : { kind }, text: text.trim() };
}

function taskNews(said: string): Rec {
  const tag = (name: string) =>
    new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(said)?.[1]?.trim() || undefined;
  return {
    task_id: tag("task-id"),
    tool_use_id: tag("tool-use-id"),
    status: tag("status"),
    summary: tag("summary"),
  };
}

export function applyTaskEnd(draft: Draft, message: Rec, at: number | undefined): void {
  const toolUseId = str(message.tool_use_id);
  const call = toolUseId ? draft.next.tools[toolUseId] : undefined;
  if (call && !call.result) return;
  pushTaskEnd(draft, message, at, !draft.next.running);
}

function pushTaskEnd(draft: Draft, news: Rec, at: number | undefined, wakes: boolean): void {
  const m = draft.next;
  const taskId = str(news.task_id);
  const status = str(news.status);
  if (!taskId || !status) return;
  const key = `te-${taskId}`;
  if (m.items.some((item) => item.key === key)) return;
  const task = m.tasks[taskId];
  draft.push({
    kind: "task_end",
    key,
    taskId,
    status,
    description: task?.description || undefined,
    taskType: task?.type || undefined,
    summary: str(news.summary),
    toolUseId: str(news.tool_use_id) ?? task?.toolUseId,
    ...(wakes ? { wakes } : {}),
    at,
  });
}

function applyShell(draft: Draft, said: string, seq: number, at: number | undefined): boolean {
  const m = draft.next;
  const input = /^\s*<bash-input>([\s\S]*)<\/bash-input>\s*$/.exec(said);
  if (input) {
    draft.push({ kind: "shell", key: `sh${seq}`, command: input[1].trim(), at });
    return true;
  }
  if (!/^\s*<bash-(stdout|stderr)>/.test(said)) return false;
  const part = (name: string) =>
    new RegExp(`<bash-${name}>([\\s\\S]*?)</bash-${name}>`).exec(said)?.[1]?.replace(/\s+$/, "") ||
    undefined;
  const last = m.items.length - 1;
  const prev = m.items[last];
  const out = { stdout: part("stdout"), stderr: part("stderr") };
  if (prev?.kind === "shell" && prev.stdout === undefined && prev.stderr === undefined) {
    draft.replaceItem(last, { ...prev, ...out });
  } else {
    draft.push({ kind: "shell", key: `sh${seq}`, command: "", ...out, at });
  }
  return true;
}

function applyGoalFeedback(draft: Draft, message: Rec, content: unknown, at: number | undefined) {
  const said = userContent(content).text;
  if (!said.startsWith("Stop hook feedback:")) return false;
  const goal = draft.next.goal;
  const reason = goal?.status === "active" ? goalFeedbackReason(said, goal.condition) : null;
  if (goal && reason !== null) {
    draft.next.goal = { ...goal, checks: [...goal.checks, { at, reason }] };
    return true;
  }
  return message.isSynthetic === true;
}

export function applyGoalStatus(
  draft: Draft,
  message: Rec,
  seq: number,
  at: number | undefined,
): void {
  const condition = str(message.condition);
  if (!condition || message.sentinel === true) return;
  const m = draft.next;
  const when = time(message.timestamp) ?? at;
  const reason = str(message.reason);
  const goal: ClaudeGoal =
    m.goal?.condition === condition ? m.goal : { condition, status: "active", checks: [] };
  if (goal.status !== "active") return;
  const met = message.met === true;
  if (met || message.failed === true) {
    m.goal = {
      ...goal,
      status: met ? "met" : "failed",
      reason,
      iterations: num(message.iterations),
      durationMs: num(message.durationMs),
      tokens: num(message.tokens),
      endedAt: when,
    };
    draft.push(goalEndNotice(m.goal, `n${seq}`));
  } else if (reason) {
    m.goal = { ...goal, checks: [...goal.checks, { at: when, reason }] };
  }
}

function goalEndNotice(goal: ClaudeGoal, key: string): NoticeItem {
  const met = goal.status === "met";
  return {
    kind: "notice",
    key,
    code: met ? "goal_met" : "goal_failed",
    detail: met ? goal.condition : (goal.reason ?? goal.condition),
    at: goal.endedAt,
  };
}

export function endGoal(model: ChatModel, told: ClaudeGoal): ChatModel {
  const goal = model.goal;
  if (!goal || goal.status !== "active" || told.status === "active") return model;
  if (told.condition !== goal.condition) return model;
  const ended: ClaudeGoal = {
    ...told,
    setAt: goal.setAt ?? told.setAt,
    checks: told.checks.length >= goal.checks.length ? told.checks : goal.checks,
    endedLive: true,
  };
  const items = [...model.items];
  let index = items.length;
  const endedAt = ended.endedAt;
  if (endedAt !== undefined) {
    while (index > 0 && (items[index - 1].at ?? 0) > endedAt) index--;
  }
  items.splice(index, 0, goalEndNotice(ended, `goal-end-${endedAt ?? goal.setAt ?? ""}`));
  return { ...model, items, goal: ended };
}
