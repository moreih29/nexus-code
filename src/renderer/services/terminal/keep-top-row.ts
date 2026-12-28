import type { Disposable, TerminalLike } from "./controller-types";
import { resizeKeepingCursor } from "./keep-cursor";

type Resized = Pick<
  TerminalLike,
  "buffer" | "cols" | "options" | "scrollLines" | "registerMarker" | "onRender" | "write"
>;

interface TopText {
  readonly line: ReturnType<TerminalLike["registerMarker"]>;
  readonly before: number;
}

const SCROLL_TRIES = 3;

const placingCursor = new WeakSet<object>();

export function cursorIsBeingPlaced(term: object): boolean {
  return placingCursor.has(term);
}

export class TopRowKeeper {
  private top: TopText | null = null;
  private awaitingRender: Disposable | null = null;
  private nextFit: (() => void) | null = null;

  constructor(private readonly mayResize: () => boolean = () => true) {}

  resize(term: Resized, fit: () => void): void {
    if (placingCursor.has(term)) {
      this.nextFit = fit;
      return;
    }
    const resize = () => resizeKeepingCursor(term, fit, (cursor) => this.placeCursor(term, cursor));
    const unsettled = this.awaitingRender !== null;
    this.stopAwaiting();
    const { viewportY = 0, baseY = 0 } = term.buffer.active;
    const known = this.top && (unsettled || rowOf(term, this.top) === viewportY) ? this.top : null;
    if (!known && viewportY >= baseY) {
      this.keep(null);
      resize();
      return;
    }
    const start = known ? Math.max(0, known.line.line) : lineStart(term, viewportY);
    const before = known ? known.before : charsBetween(term, start, viewportY);
    const linesAboveCursor = countLines(term, start);
    resize();
    const top = { line: markerAt(term, findLine(term, linesAboveCursor)), before };
    this.keep(top);
    if (scrollToText(term, top)) return;
    this.awaitingRender = term.onRender(() => {
      this.stopAwaiting();
      queueMicrotask(() => this.top === top && scrollToText(term, top));
    });
  }

  private placeCursor(term: Resized, cursor: string): void {
    placingCursor.add(term);
    term.write(cursor, () => {
      placingCursor.delete(term);
      const fit = this.nextFit;
      this.nextFit = null;
      if (fit && this.mayResize()) this.resize(term, fit);
    });
  }

  private keep(top: TopText | null): void {
    this.top?.line.dispose();
    this.top = top;
  }

  private stopAwaiting(): void {
    this.awaitingRender?.dispose();
    this.awaitingRender = null;
  }
}

function cursorRow(term: Resized): number {
  const { baseY = 0, cursorY = 0 } = term.buffer.active;
  return baseY + cursorY;
}

function startsLine(term: Resized, row: number): boolean {
  return row <= 0 || !term.buffer.active.getLine?.(row)?.isWrapped;
}

function lineStart(term: Resized, row: number): number {
  let start = row;
  while (!startsLine(term, start)) start--;
  return start;
}

function countLines(term: Resized, from: number): number {
  let lines = 0;
  for (let row = cursorRow(term); row > from; row--) if (startsLine(term, row)) lines++;
  return lines;
}

function findLine(term: Resized, linesAboveCursor: number): number {
  let row = lineStart(term, cursorRow(term));
  for (let lines = linesAboveCursor; lines > 0 && row > 0; lines--) row = lineStart(term, row - 1);
  return row;
}

function markerAt(term: Resized, row: number): TopText["line"] {
  return term.registerMarker(row - cursorRow(term));
}

function charsOf(term: Resized, row: number): number {
  return term.buffer.active.getLine?.(row)?.translateToString(true).length ?? 0;
}

function charsBetween(term: Resized, from: number, to: number): number {
  let chars = 0;
  for (let row = from; row < to; row++) chars += charsOf(term, row);
  return chars;
}

function rowOf(term: Resized, top: TopText): number {
  let row = Math.max(0, top.line.line);
  let before = top.before;
  while (before > 0 && term.buffer.active.getLine?.(row + 1)?.isWrapped) {
    before -= charsOf(term, row);
    if (before < 0) break;
    row++;
  }
  return row;
}

function scrollToText(term: Resized, top: TopText): boolean {
  const row = Math.min(rowOf(term, top), term.buffer.active.baseY ?? 0);
  for (let tries = 0; tries < SCROLL_TRIES; tries++) {
    const moved = row - (term.buffer.active.viewportY ?? row);
    if (moved === 0) return true;
    term.scrollLines(moved);
  }
  return term.buffer.active.viewportY === row;
}
