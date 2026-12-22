import type { MovedConversation } from "../../../shared/types/app-state";
import type { ListedSession } from "./sessions";

const WRITE_SLACK_MS = 2_000;

export function movedOriginals(
  listed: readonly Pick<ListedSession, "sessionId" | "lastModified">[],
  moves: readonly MovedConversation[],
  shownElsewhere?: string,
): ReadonlySet<string> {
  const modified = new Map(listed.map((s) => [s.sessionId, s.lastModified]));
  const hidden = new Set<string>();
  for (const { from, to, at } of moves) {
    const last = modified.get(from);
    if (last === undefined || last > at + WRITE_SLACK_MS) continue;
    if (modified.has(to) || to === shownElsewhere) hidden.add(from);
  }
  return hidden;
}
