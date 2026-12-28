import type { AnsiBufferLike, AnsiLineLike } from "./buffer-ansi";
import type { BufferLike } from "./controller-types";

const MAX_WRAPPED_ROWS = 60;

export interface RowsText {
  readonly text: string;
  readonly starts: readonly number[];
}

export interface WrappedLine extends RowsText {
  readonly first: number;
}

export function lineAt(buffer: AnsiBufferLike, row: number): AnsiLineLike | undefined {
  return row >= 0 && row < (buffer.length ?? 0) ? buffer.getLine?.(row) : undefined;
}

export function cursorRow({ baseY = 0, cursorY = 0 }: BufferLike): number {
  return baseY + cursorY;
}

export function continuesLine(buffer: AnsiBufferLike, row: number): boolean {
  return row > 0 && lineAt(buffer, row)?.isWrapped === true;
}

export function firstRowOf(
  buffer: AnsiBufferLike,
  row: number,
  within = Number.POSITIVE_INFINITY,
): number {
  let first = row;
  while (row - first < within && continuesLine(buffer, first)) first--;
  return first;
}

export function wrappedRowText(
  line: AnsiLineLike,
  next: AnsiLineLike | undefined,
  cols = line.length ?? 0,
): string {
  const pushedWide =
    line.getCell?.(cols - 1)?.getChars() === "" && next?.getCell?.(0)?.getWidth() === 2;
  return line.translateToString(false, 0, pushedWide ? cols - 1 : cols);
}

export function lineTextAt(buffer: BufferLike, at: number, cols: number): string {
  let text = "";
  let row = firstRowOf(buffer, at);
  do {
    const line = lineAt(buffer, row);
    if (line) text += wrappedRowText(line, lineAt(buffer, row + 1), cols);
  } while (continuesLine(buffer, ++row));
  return text;
}

function rowText(line: AnsiLineLike, next: AnsiLineLike | undefined): string {
  return next?.isWrapped ? wrappedRowText(line, next) : `${line.translateToString(true)}\n`;
}

export function rowsText(buffer: AnsiBufferLike, from = 0, to = buffer.length ?? 0): RowsText {
  const parts: string[] = [];
  const starts: number[] = [];
  let at = 0;
  let line = buffer.getLine?.(from);
  for (let y = from; y < to; y++) {
    const next = buffer.getLine?.(y + 1);
    const text = line ? rowText(line, next) : "\n";
    parts.push(text);
    starts.push(at);
    at += text.length;
    line = next;
  }
  starts.push(at);
  return { text: parts.join(""), starts };
}

export function wrappedLine(buffer: AnsiBufferLike, y: number): WrappedLine {
  const first = firstRowOf(buffer, y, MAX_WRAPPED_ROWS);
  let next = y + 1;
  while (next - y < MAX_WRAPPED_ROWS && continuesLine(buffer, next)) next++;
  const { text, starts } = rowsText(buffer, first, next);
  return { first, text: text.trimEnd(), starts };
}

export function rowAt(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((starts[mid] as number) <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

export function cellAt(
  line: AnsiLineLike,
  offset: number,
): { readonly x: number; readonly width: number } {
  const length = line.length ?? 0;
  let at = 0;
  for (let x = 0; x < length; x++) {
    const cell = line.getCell?.(x);
    const width = cell?.getWidth() ?? 1;
    if (width === 0) continue;
    at += cell?.getChars().length || 1;
    if (at > offset) return { x, width };
  }
  return { x: Math.max(0, length - 1), width: 1 };
}
