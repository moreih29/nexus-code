import type { TerminalLike } from "./controller-types";

type Resized = Pick<
  TerminalLike,
  "buffer" | "cols" | "rows" | "resize" | "scrollLines" | "registerMarker"
>;

const SCROLL_TRIES = 3;

export function resizeRowsKeepingTop(term: Resized, rows: number): void {
  const { viewportY = 0, baseY = 0, cursorY = 0 } = term.buffer.active;
  if (rows === term.rows || viewportY >= baseY) return;
  const top = term.registerMarker(viewportY - baseY - cursorY);
  term.resize(term.cols, rows);
  const row = Math.max(0, top.line);
  top.dispose();
  for (let tries = 0; tries < SCROLL_TRIES; tries++) {
    const moved = row - (term.buffer.active.viewportY ?? row);
    if (moved === 0) return;
    term.scrollLines(moved);
  }
}
