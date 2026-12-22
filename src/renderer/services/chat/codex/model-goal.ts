import type { CodexGoal } from "../goal";
import type { ChatItem } from "../model";
import {
  goalClearedNotice,
  goalEndedNotice,
  goalSetNotice,
  type Notice,
  placeByTime,
  pushNotice,
} from "../notices";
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
  if (!same) tellNotice(draft, goalSet(goal), seq, at);
  if (goal.status === "complete" && !(same && prev.status === "complete")) {
    tellNotice(draft, goalMet(goal), seq, at);
  }
}

export function goalCleared(draft: CodexDraft, seq: number, at: number | undefined): void {
  const m = draft.next;
  const goal = m.threadGoal;
  m.threadGoal = null;
  if (goal === null) return;
  pushNotice(draft, goalClearedNotice(goal?.objective, `n${seq}`, at));
}

export function placeGoal(draft: CodexDraft): void {
  const goal = draft.next.threadGoal;
  if (!goal) return;
  placeNotice(draft, goalSet(goal));
  if (goal.status === "complete") placeNotice(draft, goalMet(goal));
}

function goalSet(goal: CodexGoal): Notice {
  return goalSetNotice(goal.objective, `goal-set-${goal.createdAt ?? ""}`, goal.createdAt);
}

function goalMet({ objective, createdAt, updatedAt }: CodexGoal): Notice {
  return goalEndedNotice({ met: true, objective }, `goal-met-${createdAt ?? ""}`, updatedAt);
}

function isShown(items: readonly ChatItem[], notice: Notice): boolean {
  return items.some(
    (item) =>
      item.kind === "notice" &&
      item.code === notice.code &&
      item.detail === notice.detail &&
      item.key.startsWith(notice.key),
  );
}

function tellNotice(draft: CodexDraft, notice: Notice, seq: number, at: number | undefined): void {
  if (isShown(draft.next.items, notice)) return;
  pushNotice(draft, { ...notice, key: `${notice.key}-${seq}`, at });
}

function placeNotice(draft: CodexDraft, notice: Notice): void {
  const { at } = notice;
  if (at === undefined || isShown(draft.next.items, notice)) return;
  const index = placeByTime(draft.next.items, at + REST_OF_SECOND_MS);
  if (index === 0 && hasEarlier(draft.next)) return;
  draft.items().splice(index, 0, { kind: "notice", ...notice });
}

function hasEarlier(m: CodexModel): boolean {
  return m.history !== undefined && m.history.nextCursor !== null;
}
