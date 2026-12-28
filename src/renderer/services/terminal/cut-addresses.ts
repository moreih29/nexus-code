import { ADDRESS_CHAR } from "../../../shared/text/web-urls";
import type { AnsiBufferLike, AnsiLineLike } from "./buffer-ansi";
import { cellAt } from "./buffer-rows";

export interface RowPart {
  readonly y: number;
  readonly from: number;
  readonly text: string;
}

interface Body extends RowPart {
  readonly end: number;
  readonly gap: number;
}

export const MAX_CUT_ROWS = 60;
const MAX_GAP = 2;
const BOXED = /^(\s*[│┃║|]\s*)(.*?)\s*[│┃║|]\s*$/u;
const OPEN_ADDRESS = new RegExp(`\\bhttps?:\\/\\/${ADDRESS_CHAR}+$`, "iu");
const LEADING = new RegExp(`^${ADDRESS_CHAR}+`, "u");
const TRAILING_MARKS = /[.,;:!?*~)\]}]+$/;
const LOOKS_CUT = /[\d/=&%?#_~+-]|\.[A-Za-z]|[a-z][A-Z]/;
const OWN_START = /^(?:https?:\/\/|~\/|\.{1,2}\/)/i;
const OWN_WORD = /^(?:[^A-Za-z]+|-{1,2}[\w-]+)$/;

function columnAfter(line: AnsiLineLike, length: number): number {
  if (length === 0) return 0;
  const { x, width } = cellAt(line, length - 1);
  return x + width;
}

function bodyAt(buffer: AnsiBufferLike, y: number): Body | null {
  const line = buffer.getLine?.(y);
  if (!line || line.isWrapped || buffer.getLine?.(y + 1)?.isWrapped) return null;
  const row = line.translateToString(true);
  const boxed = BOXED.exec(row);
  const from = boxed ? (boxed[1] as string).length : row.length - row.trimStart().length;
  const text = boxed ? (boxed[2] as string) : row.slice(from);
  const end = columnAfter(line, from + text.length);
  const limit = boxed ? columnAfter(line, row.trimEnd().length) - 2 : (line.length ?? 0);
  return { y, from, text, end, gap: limit - end };
}

function leadingPart(text: string): string {
  return LEADING.exec(text)?.[0] ?? "";
}

function goesOn(body: Body, next: Body): boolean {
  const part = leadingPart(next.text);
  if (part === "" || body.gap > MAX_GAP || OWN_START.test(part)) return false;
  const whole = part.length === next.text.length;
  if (whole && next.end === body.end) return true;
  const word = part.replace(TRAILING_MARKS, "");
  return LOOKS_CUT.test(word) && (whole || (body.gap <= 0 && !OWN_WORD.test(part)));
}

export function cutAddressFrom(buffer: AnsiBufferLike, y: number): RowPart[] | null {
  if (!buffer.getLine?.(y)?.translateToString(true).includes("://")) return null;
  let last = bodyAt(buffer, y);
  if (!last || !OPEN_ADDRESS.test(last.text)) return null;
  const rows = [last];
  while (rows.length < MAX_CUT_ROWS) {
    const next = bodyAt(buffer, last.y + 1);
    if (!next || !goesOn(last, next)) break;
    rows.push(next);
    if (next.end !== last.end || leadingPart(next.text) !== next.text) break;
    last = next;
  }
  return rows.length > 1 ? rows : null;
}

export function cutAddressAt(buffer: AnsiBufferLike, y: number): RowPart[] | null {
  for (let first = y; first >= 0 && y - first < MAX_CUT_ROWS; first--) {
    const rows = cutAddressFrom(buffer, first);
    if (rows?.some((row) => row.y === y)) return rows;
    const body = bodyAt(buffer, first);
    const part = body ? leadingPart(body.text) : "";
    if (!body || part === "" || (first !== y && part !== body.text)) return null;
  }
  return null;
}
