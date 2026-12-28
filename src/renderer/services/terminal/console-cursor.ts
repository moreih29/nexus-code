import type { Disposable, TerminalLike } from "./controller-types";
import { cursorIsBeingPlaced } from "./keep-top-row";

interface CursorAnswer {
  readonly row: number;
  readonly column: number;
  readonly cols: number;
  readonly rows: number;
  readonly at: number;
}

const CURSOR_POSITION_QUERY = 6;
export const CURSOR_QUERY = "\x1b[6n";
export const CURSOR_ANSWER_MS = 1000;

const rowsMayDifferUntil = new WeakMap<object, number>();
const resizedSinceQuery = new WeakSet<object>();

export function consoleRowsMayDiffer(term: object): boolean {
  return performance.now() < (rowsMayDifferUntil.get(term) ?? 0);
}

export function noteCursorQuery(term: object, data: string): void {
  if (data.includes(CURSOR_QUERY)) resizedSinceQuery.delete(term);
}

export function followConsoleCursor(term: TerminalLike): Disposable[] {
  let answered: CursorAnswer | null = null;
  const handlers = [
    term.parser.registerCsiHandler({ final: "n" }, (params) => {
      if (params[0] !== CURSOR_POSITION_QUERY) return false;
      if (cursorIsBeingPlaced(term)) {
        term.write(CURSOR_QUERY);
        return true;
      }
      const { cols, rows } = term;
      const at = performance.now();
      answered = { ...cursorOf(term), cols, rows, at };
      if (consoleRowsMayDiffer(term) && !resizedSinceQuery.has(term))
        rowsMayDifferUntil.set(term, at + CURSOR_ANSWER_MS);
      return false;
    }),
    term.parser.registerCsiHandler({ final: "H" }, (params) => {
      const last = answered;
      const fromConsole = term.options.reflowCursorLine === true;
      if (!fromConsole) answered = null;
      if (!last || performance.now() - last.at > CURSOR_ANSWER_MS) return false;
      if ((params[0] || 1) !== last.row || (params[1] || 1) !== last.column) return false;
      const { row, column } = cursorOf(term);
      const resized = last.cols !== term.cols || last.rows !== term.rows;
      const moved = row !== last.row || column !== last.column;
      const stale = resized || (moved && fromConsole);
      if (stale) {
        answered = null;
        rowsMayDifferUntil.set(term, Number.POSITIVE_INFINITY);
      } else if (!resizedSinceQuery.has(term)) {
        rowsMayDifferUntil.delete(term);
      }
      return stale;
    }),
  ];
  const resizes = term.onResize?.(() => {
    rowsMayDifferUntil.set(term, Number.POSITIVE_INFINITY);
    resizedSinceQuery.add(term);
  });
  return resizes ? [...handlers, resizes] : handlers;
}

function cursorOf(term: TerminalLike): Pick<CursorAnswer, "row" | "column"> {
  const { cursorX = 0, cursorY = 0 } = term.buffer.active;
  return { row: cursorY + 1, column: cursorX + 1 };
}
