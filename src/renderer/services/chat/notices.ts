import type { ChatItem, NoticeCode, NoticeItem } from "./model";
import type { Draft } from "./model-draft";

export type Notice = Omit<NoticeItem, "kind">;

const TOLD_ONCE: ReadonlySet<NoticeCode> = new Set(["error", "compacted"]);

export function pushNotice(draft: Draft, notice: Notice): void {
  const last = draft.next.items.at(-1);
  if (
    TOLD_ONCE.has(notice.code) &&
    last?.kind === "notice" &&
    last.code === notice.code &&
    last.detail === notice.detail
  )
    return;
  draft.push({ kind: "notice", ...notice });
}

export function goalSetNotice(objective: string, key: string, at: number | undefined): Notice {
  return { key, code: "goal_set", detail: objective, at };
}

export function goalClearedNotice(
  objective: string | undefined,
  key: string,
  at: number | undefined,
): Notice {
  return { key, code: "goal_cleared", detail: objective, at };
}

export function goalEndedNotice(
  goal: { met: boolean; objective: string; reason?: string },
  key: string,
  at: number | undefined,
): Notice {
  return {
    key,
    code: goal.met ? "goal_met" : "goal_failed",
    detail: goal.met ? goal.objective : (goal.reason ?? goal.objective),
    at,
  };
}

export const REST_OF_SECOND_MS = 999;

export function placeByTime(items: readonly ChatItem[], at: number | undefined): number {
  if (at === undefined) return items.length;
  return items.findLastIndex((item) => (item.at ?? 0) <= at) + 1;
}

export function withNotice(items: readonly ChatItem[], index: number, notice: Notice): ChatItem[] {
  return [...items.slice(0, index), { kind: "notice", ...notice }, ...items.slice(index)];
}
