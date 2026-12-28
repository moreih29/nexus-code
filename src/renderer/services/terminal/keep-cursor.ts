import { continuesLine, cursorRow, firstRowOf, lineAt, wrappedRowText } from "./buffer-rows";
import type { BufferLike, TerminalLike } from "./controller-types";

type Resized = Pick<TerminalLike, "buffer" | "cols"> & {
  options: Pick<TerminalLike["options"], "reflowCursorLine">;
};

export function resizeKeepingCursor(
  term: Resized,
  resize: () => void,
  place: (cursor: string) => void,
): void {
  const { active } = term.buffer;
  if (!term.options.reflowCursorLine || active.type === "alternate") {
    resize();
    return;
  }
  const { cols } = term;
  let chars = textOf(active, cursorRow(active), active.cursorX ?? 0).length;
  for (let row = cursorRow(active); continuesLine(active, row); row--)
    chars += rowText(active, row - 1, cols).length;
  resize();
  if (term.cols === cols) return;

  let row = firstRowOf(active, cursorRow(active));
  for (; continuesLine(active, row + 1); row++) {
    const { length } = rowText(active, row, term.cols);
    if (chars < length) break;
    chars -= length;
  }
  let column = 0;
  while (column < term.cols && textOf(active, row, column).length < chars) column++;
  if (column > 0 && widthAt(active, row, column) === 0) column++;

  const { baseY = 0, cursorX, cursorY } = active;
  if (row < baseY) return;
  if (column === term.cols && !textOf(active, row + 1, 1).trim()) {
    place(cursorTo(row - baseY, column - 1) + wrapAfter(active, row, column));
    return;
  }
  if (row - baseY !== cursorY || column !== cursorX) place(cursorTo(row - baseY, column));
}

export function cursorTo(row: number, column: number): string {
  return `\x1b[${row + 1};${column + 1}f`;
}

function wrapAfter(buffer: BufferLike, row: number, cols: number): string {
  const wide = widthAt(buffer, row, cols - 1) === 0;
  const last = lineAt(buffer, row)
    ?.getCell?.(cols - (wide ? 2 : 1))
    ?.getChars();
  return `${wide ? "\b" : ""}${last || " "} \b`;
}

function widthAt(buffer: BufferLike, row: number, column: number): number | undefined {
  return lineAt(buffer, row)?.getCell?.(column)?.getWidth();
}

function textOf(buffer: BufferLike, row: number, end: number): string {
  return lineAt(buffer, row)?.translateToString(false, 0, end) ?? "";
}

function rowText(buffer: BufferLike, row: number, cols: number): string {
  const line = lineAt(buffer, row);
  return line ? wrappedRowText(line, lineAt(buffer, row + 1), cols) : "";
}
