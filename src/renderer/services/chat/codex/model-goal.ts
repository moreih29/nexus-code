import type { CodexGoal } from "../goal";
import type { ChatItem, NoticeItem } from "../model";
import type { CodexDraft, CodexModel } from "./model";
import { nextGoal } from "./model-threads";

const REST_OF_SECOND_MS = 999;

export function goalTold(
  draft: CodexDraft,
  raw: unknown,
  seq: number,
  at: number | undefined,
  justSet = false,
): void {
  const m = draft.next;
  const prev = m.threadGoal;
  const goal = nextGoal(prev, raw, at);
  m.threadGoal = goal;
  if (!goal) return;
  if (prev === undefined && !justSet) {
    placeGoal(draft);
    return;
  }
  const same = prev?.objective === goal.objective && prev.createdAt === goal.createdAt;
  if (!same) pushNotice(draft, goalSet(goal), seq, at);
  if (goal.status === "complete" && !(same && prev.status === "complete")) {
    pushNotice(draft, goalMet(goal), seq, at);
  }
}

export function goalCleared(draft: CodexDraft, seq: number, at: number | undefined): void {
  const m = draft.next;
  const goal = m.threadGoal;
  m.threadGoal = null;
  if (goal === null) return;
  draft.push({
    kind: "notice",
    key: `n${seq}`,
    code: "goal_cleared",
    detail: goal?.objective,
    at,
  });
}

export function placeGoal(draft: CodexDraft): void {
  const goal = draft.next.threadGoal;
  if (!goal) return;
  placeNotice(draft, goalSet(goal));
  if (goal.status === "complete") placeNotice(draft, goalMet(goal));
}

type GoalNotice = Pick<NoticeItem, "key" | "code" | "detail" | "at">;

function goalSet(goal: CodexGoal): GoalNotice {
  return {
    key: `goal-set-${goal.createdAt ?? ""}`,
    code: "goal_set",
    detail: goal.objective,
    at: goal.createdAt,
  };
}

function goalMet(goal: CodexGoal): GoalNotice {
  return {
    key: `goal-met-${goal.createdAt ?? ""}`,
    code: "goal_met",
    detail: goal.objective,
    at: goal.updatedAt,
  };
}

function isShown(items: readonly ChatItem[], notice: GoalNotice): boolean {
  return items.some(
    (item) =>
      item.kind === "notice" &&
      item.code === notice.code &&
      item.detail === notice.detail &&
      item.key.startsWith(notice.key),
  );
}

function pushNotice(
  draft: CodexDraft,
  notice: GoalNotice,
  seq: number,
  at: number | undefined,
): void {
  if (isShown(draft.next.items, notice)) return;
  draft.push({ kind: "notice", ...notice, key: `${notice.key}-${seq}`, at });
}

function placeNotice(draft: CodexDraft, notice: GoalNotice): void {
  const { at } = notice;
  if (at === undefined || isShown(draft.next.items, notice)) return;
  const before = draft.next.items.findLastIndex(
    (item) => item.at !== undefined && item.at <= at + REST_OF_SECOND_MS,
  );
  if (before < 0 && hasEarlier(draft.next)) return;
  draft.items().splice(before + 1, 0, { kind: "notice", ...notice });
}

function hasEarlier(m: CodexModel): boolean {
  return m.history !== undefined && m.history.nextCursor !== null;
}
