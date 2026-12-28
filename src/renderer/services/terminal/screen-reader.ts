import {
  type AnsiScreen,
  bufferScreen,
  type CursorAt,
  type KeptRows,
  type Row,
} from "./buffer-ansi";
import { cursorRow } from "./buffer-rows";
import type { MarkerLike, TerminalLike } from "./controller-types";
import { MAX_CUT_ROWS } from "./cut-addresses";
import { rowUrlsOf } from "./web-links";

export interface ScreenReader {
  read(lines: number): AnsiScreen;
  dispose(): void;
}

export function readTerminalScreen(
  term: TerminalLike | null,
  lines: number,
  cursorHidden: boolean,
  kept?: KeptRows,
): AnsiScreen {
  const buffer = term?.buffer.active;
  if (!term || !buffer?.getLine || buffer.length === undefined) return { text: "" };
  const { cursorX, cursorY } = buffer;
  const shown = !cursorHidden && cursorX !== undefined && cursorY !== undefined;
  const cursor: CursorAt | null = shown ? { row: cursorRow(buffer), cell: cursorX } : null;
  return bufferScreen(buffer, lines, cursor, rowUrlsOf(term), kept);
}

export class SettledRows implements KeptRows {
  private rows = new Map<number, Row>();
  private mark: { marker: MarkerLike; row: number } | null = null;
  private readonly resized: { dispose(): void } | undefined;

  constructor(private readonly term: TerminalLike) {
    this.resized = term.onResize?.(() => this.forget());
  }

  follow(): void {
    const { mark } = this;
    if (!mark) return;
    const { line } = mark.marker;
    if (line < 0 || !this.term.markers?.includes(mark.marker)) {
      this.forget();
      return;
    }
    const gone = mark.row - line;
    if (gone === 0) return;
    mark.row = line;
    const moved = new Map<number, Row>();
    for (const row of this.rows.values()) {
      const start = row.start - gone;
      if (start >= 0) moved.set(row.end - gone, { ...row, start, end: row.end - gone });
    }
    this.rows = moved;
  }

  endingAt(y: number): Row | undefined {
    return this.rows.get(y);
  }

  keep(rows: readonly Row[]): void {
    this.forget();
    const buffer = this.term.buffer.active;
    const settled = (buffer.baseY ?? 0) - MAX_CUT_ROWS;
    if (settled <= 0) return;
    const row = (buffer.baseY ?? 0) - 1;
    const marker = this.term.registerMarker(row - cursorRow(buffer));
    if (!marker) return;
    this.mark = { marker, row };
    for (const one of rows) {
      if (one.end < settled && one.ansi !== undefined) this.rows.set(one.end, one);
    }
  }

  dispose(): void {
    this.forget();
    this.resized?.dispose();
  }

  private forget(): void {
    this.mark?.marker.dispose();
    this.mark = null;
    this.rows = new Map();
  }
}

export function createScreenReader(
  shown: () => { readonly term: TerminalLike | null; readonly cursorHidden: boolean },
): ScreenReader {
  let kept: { readonly term: TerminalLike; readonly rows: SettledRows } | null = null;
  const dispose = () => {
    kept?.rows.dispose();
    kept = null;
  };
  return {
    read(lines) {
      const { term, cursorHidden } = shown();
      if (term !== kept?.term) dispose();
      if (!term || term.buffer.active.type === "alternate") {
        return readTerminalScreen(term, lines, cursorHidden);
      }
      kept ??= { term, rows: new SettledRows(term) };
      kept.rows.follow();
      return readTerminalScreen(term, lines, cursorHidden, kept.rows);
    },
    dispose,
  };
}
