import { REPLY_TOO_LONG } from "./model";

export class CodexReplyTooLongError extends Error {
  constructor() {
    super(REPLY_TOO_LONG);
    this.name = "CodexReplyTooLongError";
  }
}

export type TurnRequest = (
  method: string,
  params: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export interface TurnPageSize {
  limit: number;
  itemsView: "full" | "summary";
}

export const HISTORY_PAGE_TURNS = 20;

export function smallerTurnPage(size: TurnPageSize): TurnPageSize | undefined {
  if (size.limit > 1) return { ...size, limit: Math.max(1, Math.floor(size.limit / 4)) };
  if (size.itemsView === "full") return { limit: 1, itemsView: "summary" };
  return undefined;
}

export async function requestTurnsPage(
  request: TurnRequest,
  params: Record<string, unknown>,
  size: TurnPageSize,
): Promise<{ result: Record<string, unknown>; size: TurnPageSize }> {
  let current = size;
  for (;;) {
    try {
      const result = await request("thread/turns/list", {
        ...params,
        itemsView: current.itemsView,
        limit: current.limit,
      });
      return { result, size: current };
    } catch (error) {
      const smaller = error instanceof CodexReplyTooLongError && smallerTurnPage(current);
      if (!smaller) throw error;
      current = smaller;
    }
  }
}

export function widerTurnPage(size: TurnPageSize, widest: number): TurnPageSize {
  return size.itemsView === "summary"
    ? { limit: 1, itemsView: "full" }
    : { ...size, limit: Math.min(widest, size.limit * 2) };
}
