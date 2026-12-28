import type { AnsiBufferLike, AnsiLineLike } from "./buffer-ansi";

const MAX_WRAPPED_ROWS = 60;

export interface RowsText {
  readonly text: string;
  readonly starts: readonly number[];
}

export interface WrappedLine extends RowsText {
  readonly first: number;
}

function rowText(line: AnsiLineLike, next: AnsiLineLike | undefined): string {
  if (!next?.isWrapped) return `${line.translateToString(true)}\n`;
  const text = line.translateToString(false);
  const last = line.getCell?.((line.length ?? 0) - 1);
  const pushedWide = last?.getChars() === "" && last.getWidth() === 1;
  return pushedWide && next.getCell?.(0)?.getWidth() === 2 ? text.slice(0, -1) : text;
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
  const wrapped = (row: number) => buffer.getLine?.(row)?.isWrapped === true;
  let first = y;
  while (first > 0 && y - first < MAX_WRAPPED_ROWS && wrapped(first)) first--;
  let next = y + 1;
  while (next - y < MAX_WRAPPED_ROWS && wrapped(next)) next++;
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
