import { Draft } from "../model-draft";
import { str } from "../values";
import { type CodexDraft, type CodexModel, emptyCodexModel, type Rec } from "./model";
import { placeGoal } from "./model-goal";
import { applyNativeAgent } from "./model-responses";
import { applyAgentTranscript, applyTurns } from "./model-threads";

export interface CodexHistory {
  threadId: string;
  nextCursor: string | null | undefined;
  from: number;
}

function isWindowRequest(request: Rec): boolean {
  return (
    request.sortDirection === "desc" &&
    (request.itemsView === "full" || request.itemsView === "summary")
  );
}

export function codexHistoryRequested(m: CodexModel, request: Rec): void {
  const threadId = str(request.threadId);
  if (!threadId || threadId !== m.threadId || !isWindowRequest(request)) return;
  if (request.cursor === undefined || request.cursor === null) {
    m.history = { threadId, nextCursor: undefined, from: m.items.length };
  }
}

export function codexHistoryFailed(m: CodexModel, request: Rec): void {
  const history = m.history;
  if (!history || request.threadId !== history.threadId || !isWindowRequest(request)) return;
  if (history.nextCursor === undefined) m.history = undefined;
}

export function forgetPendingCodexHistory(m: CodexModel): void {
  if (m.history && m.history.nextCursor === undefined) m.history = undefined;
}

function ascendingTurns(result: Rec): unknown[] | undefined {
  return Array.isArray(result.data) ? [...result.data].reverse() : undefined;
}

function nextCursorOf(result: Rec, turns: unknown[]): string | null {
  const cursor = str(result.nextCursor);
  return cursor && turns.length > 0 ? cursor : null;
}

export function applyHistoryPage(
  draft: CodexDraft,
  request: Rec,
  result: Rec,
  seq: number,
  at: number | undefined,
): boolean {
  const m = draft.next;
  const threadId = str(request.threadId);
  if (!threadId || !isWindowRequest(request)) return false;
  if (threadId !== m.threadId) {
    if (m.tasks[threadId]?.type !== "codex_subagent") return false;
    const turns = ascendingTurns(result);
    if (!turns) return true;
    applyNativeAgent(m, threadId, { turns }, undefined, undefined, at);
    applyAgentTranscript(draft, threadId, { id: threadId, turns }, seq);
    return true;
  }
  const history = m.history;
  if (!history || history.threadId !== threadId) return true;
  const first = request.cursor === undefined || request.cursor === null;
  const turns = ascendingTurns(result);
  if (
    !turns ||
    (first ? history.nextCursor !== undefined : history.nextCursor !== request.cursor)
  ) {
    if (first) m.history = undefined;
    return true;
  }
  if (first && history.from > 0 && m.running) {
    m.history = undefined;
    return true;
  }
  const page = new Draft<CodexModel>({
    ...emptyCodexModel(),
    threadId,
    version: m.version,
    appServerVersion: m.appServerVersion,
  });
  applyTurns(Object.assign(page, { installedVersion: draft.installedVersion }), turns, seq, true);
  const earlier = page.next;
  const kept = first ? m.items.slice(Math.min(history.from, m.items.length)) : m.items;
  const seen = new Set(kept.map((item) => item.key));
  const items = draft.items();
  items.splice(0, items.length, ...earlier.items.filter((item) => !seen.has(item.key)), ...kept);
  for (const tool of Object.values(earlier.tools)) {
    if (!m.tools[tool.id]) draft.setTool(tool.id, () => tool);
  }
  m.tasks = { ...earlier.tasks, ...m.tasks };
  m.reviewTurn ??= earlier.reviewTurn;
  m.history = { threadId, nextCursor: nextCursorOf(result, turns), from: 0 };
  placeGoal(draft);
  return true;
}
