import type { TerminalLike } from "./controller-types";

type Resized = Pick<TerminalLike, "buffer" | "cols" | "rows" | "resize" | "scrollLines">;

const SCROLL_TRIES = 3;

export function resizeRowsKeepingTop(term: Resized, rows: number): void {
  const { viewportY = 0, baseY = 0 } = term.buffer.active;
  if (rows === term.rows || viewportY >= baseY) return;
  term.resize(term.cols, rows);
  for (let tries = 0; tries < SCROLL_TRIES; tries++) {
    const moved = viewportY - (term.buffer.active.viewportY ?? viewportY);
    if (moved === 0) return;
    term.scrollLines(moved);
  }
}
