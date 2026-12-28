import type { TerminalCaret } from "../../../../packages/remote-protocol/src";

export interface CellLike {
  getWidth(): number;
  getChars(): string;
  isFgDefault(): boolean;
  isFgPalette(): boolean;
  isFgRGB(): boolean;
  getFgColor(): number;
  isBgDefault(): boolean;
  isBgPalette(): boolean;
  isBgRGB(): boolean;
  getBgColor(): number;
  isBold(): number;
  isDim(): number;
  isItalic(): number;
  isUnderline(): number;
  isBlink(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
  isOverline(): number;
}

export interface AnsiLineLike {
  readonly isWrapped: boolean;
  readonly length?: number;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
  getCell?(x: number, cell?: CellLike): CellLike | undefined;
}

export interface AnsiBufferLike {
  readonly length?: number;
  getLine?(y: number): AnsiLineLike | undefined;
  getNullCell?(): CellLike;
}

export type RowUrls = (y: number) => (x: number, cell: CellLike) => string | undefined;

const ESC = "\x1b[";
const MAX_URL_LENGTH = 2048;

export function carriesInOsc(url: string): boolean {
  return url !== "" && url.length <= MAX_URL_LENGTH && !/\p{Cc}/u.test(url);
}

function linkMark(url: string): string {
  return `\x1b]8;;${url}\x1b\\`;
}

function colorParams(
  palette: boolean,
  rgb: boolean,
  color: number,
  base: number,
  bright: number,
  extended: number,
): string[] {
  if (palette) {
    if (color < 8) return [String(base + color)];
    if (color < 16) return [String(bright + color - 8)];
    return [String(extended), "5", String(color)];
  }
  if (rgb) {
    return [
      String(extended),
      "2",
      String((color >> 16) & 0xff),
      String((color >> 8) & 0xff),
      String(color & 0xff),
    ];
  }
  return [];
}

export function sgrOf(cell: CellLike): string {
  const params: string[] = [];
  if (cell.isBold()) params.push("1");
  if (cell.isDim()) params.push("2");
  if (cell.isItalic()) params.push("3");
  if (cell.isUnderline()) params.push("4");
  if (cell.isBlink()) params.push("5");
  if (cell.isInverse()) params.push("7");
  if (cell.isInvisible()) params.push("8");
  if (cell.isStrikethrough()) params.push("9");
  if (cell.isOverline()) params.push("53");
  params.push(...colorParams(cell.isFgPalette(), cell.isFgRGB(), cell.getFgColor(), 30, 90, 38));
  params.push(...colorParams(cell.isBgPalette(), cell.isBgRGB(), cell.getBgColor(), 40, 100, 48));
  return params.join(";");
}

function blank(cell: CellLike): boolean {
  const chars = cell.getChars();
  return (
    (chars === "" || chars === " ") &&
    cell.isBgDefault() &&
    !cell.isInverse() &&
    !cell.isUnderline() &&
    !cell.isStrikethrough() &&
    !cell.isOverline()
  );
}

function rowAnsi(
  line: AnsiLineLike,
  cell: CellLike | undefined,
  trim: boolean,
  urlOf?: ReturnType<RowUrls>,
): string {
  const at = line.getCell?.bind(line);
  if (!at || line.length === undefined) return line.translateToString(trim);
  let end = line.length;
  if (trim) {
    while (end > 0) {
      const c = at(end - 1, cell);
      if (c && !blank(c)) break;
      end--;
    }
  }
  let out = "";
  let style = "";
  let link = "";
  for (let x = 0; x < end; x++) {
    const c = at(x, cell);
    if (!c || c.getWidth() === 0) continue;
    const url = urlOf?.(x, c) ?? "";
    if (url !== link) {
      out += linkMark(url);
      link = url;
    }
    const sgr = sgrOf(c);
    if (sgr !== style) {
      out += sgr ? `${ESC}0;${sgr}m` : `${ESC}0m`;
      style = sgr;
    }
    out += c.getChars() || " ";
  }
  if (style) out += `${ESC}0m`;
  if (link) out += linkMark("");
  return out;
}

export interface CursorAt {
  row: number;
  cell: number;
}

export interface AnsiScreen {
  text: string;
  caret?: TerminalCaret;
}

export interface Row {
  start: number;
  end: number;
  text: string;
  ansi?: string;
}

export interface KeptRows {
  endingAt(y: number): Row | undefined;
  keep(rows: readonly Row[]): void;
}

export function lastRows(buffer: AnsiBufferLike, lines: number, kept?: KeptRows): Row[] {
  const rows: Row[] = [];
  let shown = 0;
  let end = -1;
  let text = "";
  for (let y = (buffer.length ?? 0) - 1; y >= 0 && shown < lines; y--) {
    const known = end < 0 ? kept?.endingAt(y) : undefined;
    if (known) {
      rows.push(known);
      if (shown > 0 || known.text.trim() !== "") shown++;
      y = known.start;
      continue;
    }
    const line = buffer.getLine?.(y);
    if (!line) continue;
    if (end < 0) end = y;
    text = line.translateToString(true) + text;
    if (line.isWrapped && y > 0) continue;
    rows.push({ start: y, end, text });
    if (shown > 0 || text.trim() !== "") shown++;
    end = -1;
    text = "";
  }
  return rows.reverse();
}

export function countToLastText(rows: readonly Row[]): number {
  let count = rows.length;
  while (count > 0 && rows[count - 1]?.text.trim() === "") count--;
  return count;
}

function caretColumn(
  buffer: AnsiBufferLike,
  row: Row,
  cursor: CursorAt,
  cell: CellLike | undefined,
): number | undefined {
  let column = 0;
  for (let y = row.start; y <= cursor.row; y++) {
    const line = buffer.getLine?.(y);
    const at = line?.getCell?.bind(line);
    if (!line || !at || line.length === undefined) return undefined;
    const end = y === cursor.row ? cursor.cell : line.length;
    for (let x = 0; x < end; x++) {
      const c = at(x, cell);
      if (c?.getWidth() === 0) continue;
      column += c ? Array.from(c.getChars() || " ").length : 1;
    }
  }
  return column;
}

export function bufferScreen(
  buffer: AnsiBufferLike,
  lines: number,
  cursor?: CursorAt | null,
  urls?: RowUrls,
  kept?: KeptRows,
): AnsiScreen {
  const rows = lastRows(buffer, lines, kept);
  const last = countToLastText(rows);
  const cell = buffer.getNullCell?.();
  for (const row of rows.slice(0, last)) {
    if (row.ansi !== undefined) continue;
    row.ansi = "";
    for (let y = row.start; y <= row.end; y++) {
      const line = buffer.getLine?.(y);
      if (line) row.ansi += rowAnsi(line, cell, y === row.end, urls?.(y));
    }
  }
  kept?.keep(rows);
  const text = rows
    .slice(0, last)
    .map((row) => row.ansi)
    .join("\n");
  if (!cursor) return { text };
  const at = rows.findIndex((row) => row.start <= cursor.row && cursor.row <= row.end);
  const row = rows[at];
  if (!row) return { text };
  const column = caretColumn(buffer, row, cursor, cell);
  return column === undefined ? { text } : { text, caret: { line: at, column } };
}

export function bufferAnsi(buffer: AnsiBufferLike, lines: number, urls?: RowUrls): string {
  return bufferScreen(buffer, lines, null, urls).text;
}
