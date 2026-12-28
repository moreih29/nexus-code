import {
  type ChatLine,
  type ChatModel,
  emptyModel,
  isWaiting,
  noteTurnActivity,
  type ToolCall,
  type UserItem,
} from "../model";
import { applySys, Draft } from "../model-draft";
import { num, type Rec, rec, str } from "../values";
import { applyAssistant } from "./stream-assistant";
import { applyControlRequest, applyControlResponse, userContent } from "./stream-control";
import { applyStreamEvent, applySystem } from "./stream-system";
import { applyGoalStatus, applyResult, applyUserOut } from "./stream-user";

export {
  isCommandOutput,
  mainCallContextTokens,
  typedCommand,
  withContextTokens,
} from "./stream-assistant";
export { endGoal } from "./stream-user";

export type TranscriptLine = ChatLine & { dir: "out"; replay: true };

export const SENDER_KINDS: ReadonlySet<string> = new Set(["peer", "channel", "coordinator"]);

export function time(value: unknown): number | undefined {
  const text = str(value);
  if (text === undefined) return undefined;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? undefined : ms;
}

export function applyLine(prev: ChatModel, line: ChatLine, now: number = Date.now()): ChatModel {
  if (line.seq <= prev.lastSeq) return prev;
  const draft = new Draft(prev);
  applyLineTo(draft, line, now);
  return draft.next;
}

function applyLineTo(draft: Draft, line: ChatLine, now: number): void {
  draft.next.lastSeq = line.seq;
  const message = rec(line.message);
  if (!message) return;
  const at = line.at ?? (line.replay ? undefined : now);
  if (line.dir === "sys") applySys(draft, message, line.seq, at);
  else if (line.dir === "in") applyIn(draft, message, line.seq, at);
  else applyOut(draft, message, line.seq, at, !line.replay);
}

export function applyLines(prev: ChatModel, lines: readonly ChatLine[], now?: number): ChatModel {
  return reduceLines(prev, lines, now, true);
}

export function applyTranscriptLines(lines: readonly TranscriptLine[]): ChatModel {
  return reduceLines(emptyModel(), lines, undefined, false);
}

function reduceLines(
  prev: ChatModel,
  lines: readonly ChatLine[],
  now: number | undefined,
  matchSentInputs: boolean,
): ChatModel {
  let draft: Draft | undefined;
  for (const line of lines) {
    if (line.seq <= (draft?.next ?? prev).lastSeq) continue;
    draft ??= new Draft(prev, matchSentInputs);
    applyLineTo(draft, line, now ?? Date.now());
  }
  return draft?.next ?? prev;
}

function applyIn(draft: Draft, message: Rec, seq: number, at: number | undefined): void {
  const m = draft.next;
  switch (message.type) {
    case "user": {
      const { text, images } = userContent(rec(message.message)?.content);
      const sentUuid = str(message.uuid);
      const queued = m.running && message.priority !== "now";
      draft.push({
        kind: "user",
        key: `u${seq}`,
        text,
        images,
        state: "sent",
        ...(sentUuid ? { sentUuid } : {}),
        ...(queued ? { queued } : {}),
        at,
      });
      if (!m.running) {
        m.running = true;
        m.turn = { id: `claude-${seq}`, startedAt: at, outputTokens: 0, thinkingTokens: 0 };
        noteTurnActivity(m, at);
      }
      return;
    }
    case "control_request": {
      const id = str(message.request_id);
      const request = rec(message.request);
      const subtype = str(request?.subtype);
      if (id && request && subtype) m.outgoing = { ...m.outgoing, [id]: { subtype, request } };
      if (subtype === "interrupt" && id && m.running) {
        m.interrupting = true;
        m.interruptRequestId = id;
      }
      return;
    }
    case "control_response": {
      const response = rec(message.response);
      const id = str(response?.request_id);
      if (!id) return;
      const answered = m.permissions.find((p) => p.requestId === id);
      if (!answered) return;
      m.permissions = m.permissions.filter((p) => p.requestId !== id);
      const behavior = str(rec(response?.response)?.behavior);
      if (behavior === "deny" && answered.toolUseId) {
        const toolUseId = answered.toolUseId;
        if (m.tools[toolUseId])
          draft.setTool(toolUseId, (t) => ({ ...(t as ToolCall), status: "denied" }));
      }
      return;
    }
  }
}

function applyOut(
  draft: Draft,
  message: Rec,
  seq: number,
  at: number | undefined,
  live = true,
): void {
  switch (message.type) {
    case "system":
      applySystem(draft, message, seq, at);
      return;
    case "stream_event":
      applyStreamEvent(draft, message);
      if (!message.parent_tool_use_id) noteTurnActivity(draft.next, at);
      return;
    case "assistant":
      applyAssistant(draft, message, seq, at);
      if (!message.parent_tool_use_id) noteTurnActivity(draft.next, at);
      return;
    case "user":
      applyUserOut(draft, message, seq, at, live);
      if (!message.parent_tool_use_id) noteTurnActivity(draft.next, at);
      return;
    case "result":
      applyResult(draft, message, seq, at);
      return;
    case "goal_status":
      applyGoalStatus(draft, message, seq, at);
      return;
    case "control_request":
      applyControlRequest(draft, message);
      return;
    case "control_cancel_request": {
      const id = str(message.request_id);
      if (id) draft.next.permissions = draft.next.permissions.filter((p) => p.requestId !== id);
      return;
    }
    case "control_response":
      applyControlResponse(draft, message, seq, at);
      return;
    case "command_lifecycle": {
      const uuid = str(message.command_uuid);
      if (!uuid) return;
      if (message.state === "started") {
        startSent(draft, uuid, seq, at);
        return;
      }
      if (message.state !== "cancelled") return;
      const index = draft.next.items.findIndex((item) => isWaiting(item) && item.sentUuid === uuid);
      if (index >= 0) draft.removeItem(index);
      return;
    }
    case "conversation_reset": {
      const m = draft.next;
      m.items = [{ kind: "notice", key: `n${seq}`, code: "cleared", at }];
      m.tools = {};
      m.agentItems = {};
      m.contextUsage = undefined;
      m.clears = (m.clears ?? 0) + 1;
      m.goal = undefined;
      return;
    }
    case "rate_limit_event": {
      const info = rec(message.rate_limit_info);
      const status = str(info?.status);
      if (info && status) {
        draft.next.rateLimit = {
          status,
          resetsAt: num(info.resetsAt),
          rateLimitType: str(info.rateLimitType),
        };
      }
      return;
    }
  }
}

function startSent(draft: Draft, uuid: string, seq: number, at: number | undefined): void {
  const m = draft.next;
  const index = m.items.findIndex(
    (item) => item.kind === "user" && item.state === "sent" && item.sentUuid === uuid,
  );
  if (index < 0) return;
  const item = m.items[index] as UserItem;
  if (item.queued) {
    const { queued: _queued, ...read } = item;
    draft.removeItem(index);
    draft.push({ ...read, at: at ?? item.at });
  }
  if (!m.running && m.process === "running") {
    m.running = true;
    m.turn = { id: `claude-${seq}`, startedAt: at, outputTokens: 0, thinkingTokens: 0 };
    noteTurnActivity(m, at);
  }
}
