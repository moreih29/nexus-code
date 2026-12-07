import { Budget } from "./link-text-scan";

export function blank(from: number, to: number, into: string[]): void {
  for (let i = from; i < to; i++) if (into[i] !== "\n" && into[i] !== "\r") into[i] = " ";
}

export interface Line {
  readonly start: number;
  readonly end: number;
}

export function linesOf(text: string, budget: Budget): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== "\n" && c !== "\r") continue;
    if (budget.stops("lines", start)) return lines;
    lines.push({ start, end: i });
    if (c === "\r" && text[i + 1] === "\n") i++;
    start = i + 1;
  }
  if (!budget.stops("lines", start)) lines.push({ start, end: text.length });
  return lines;
}

function isBlank(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (text[i] !== " " && text[i] !== "\t") return false;
  return true;
}

interface Indent {
  readonly at: number;
  readonly col: number;
}

function indentAt(text: string, at: number, end: number, col: number): Indent {
  let i = at;
  let column = col;
  for (; i < end; i++) {
    if (text[i] === " ") column++;
    else if (text[i] === "\t") column += 4 - (column % 4);
    else break;
  }
  return { at: i, col: column };
}

function quotesAt(text: string, line: Line, most: number): { quotes: number; at: number } {
  let at = line.start;
  let quotes = 0;
  while (quotes < most) {
    const lead = indentAt(text, at, line.end, 0);
    if (lead.col > 3 || text[lead.at] !== ">") break;
    at = lead.at + 1;
    if (text[at] === " " || text[at] === "\t") at++;
    quotes++;
  }
  return { quotes, at };
}

function listMarkerEnd(text: string, at: number, end: number, interrupts: boolean): number {
  let i = at;
  const c = text[at];
  if (c === "*" || c === "+" || c === "-") i++;
  else {
    while (i < end && i - at < 9 && (text[i] as string) >= "0" && (text[i] as string) <= "9") i++;
    if (i === at || (text[i] !== "." && text[i] !== ")")) return -1;
    if (interrupts && text.slice(at, i) !== "1") return -1;
    i++;
  }
  if (i === end) return interrupts ? -1 : i;
  return text[i] === " " || text[i] === "\t" ? i : -1;
}

interface FenceRun {
  readonly char: string;
  readonly size: number;
  readonly rest: number;
}

function fenceAt(text: string, at: number, end: number): FenceRun | null {
  const char = text[at];
  if (char !== "`" && char !== "~") return null;
  let i = at;
  while (i < end && text[i] === char) i++;
  if (i - at < 3) return null;
  if (char === "`" && text.slice(i, end).includes("`")) return null;
  return { char, size: i - at, rest: i };
}

function headingAt(text: string, at: number, end: number): boolean {
  let i = at;
  while (i < end && i - at < 7 && text[i] === "#") i++;
  return i > at && i - at <= 6 && (i === end || text[i] === " " || text[i] === "\t");
}

function startsBlock(text: string, at: number, end: number): boolean {
  return (
    text[at] === ">" ||
    text.startsWith("<!--", at) ||
    listMarkerEnd(text, at, end, true) !== -1 ||
    fenceAt(text, at, end) !== null ||
    headingAt(text, at, end)
  );
}

function bareItem(text: string, at: number, end: number): boolean {
  let i = at;
  for (;;) {
    const marker = listMarkerEnd(text, i, end, false);
    if (marker === -1) return false;
    i = indentAt(text, marker, end, 0).at;
    if (i === end) return true;
  }
}

export function blockBreaks(text: string, lines: readonly Line[], budget: Budget): number[] {
  const breaks: number[] = [];
  let quoted = 0;
  let paragraph = false;
  let code = false;
  let heading = false;
  let gap = false;
  for (const [n, line] of lines.entries()) {
    if (budget.stops("breaks", line.start)) break;
    const { quotes, at } = quotesAt(text, line, Number.POSITIVE_INFINITY);
    const lead = indentAt(text, at, line.end, 0);
    const empty = lead.at === line.end;
    if (quotes < quoted && paragraph && !empty && !startsBlock(text, lead.at, line.end)) continue;
    const indented: boolean = !empty && lead.col >= 4 && (code || !paragraph);
    const opens =
      empty ||
      gap ||
      heading ||
      quotes !== quoted ||
      indented !== code ||
      (!indented && startsBlock(text, lead.at, line.end));
    if (n > 0 && opens) breaks.push(line.start);
    quoted = quotes;
    const bare: boolean = !empty && !indented && bareItem(text, lead.at, line.end);
    code = indented;
    gap = empty || bare;
    heading = !empty && !indented && headingAt(text, lead.at, line.end);
    paragraph = !empty && !indented && !heading && !bare;
  }
  return breaks;
}

interface OpenBlock {
  readonly from: number;
  readonly quotes: number;
  readonly base: number;
}

interface OpenFence extends FenceRun, OpenBlock {}

interface Container {
  readonly at: number;
  readonly col: number;
  readonly base: number;
}

function blankFences(text: string, lines: readonly Line[], out: string[], budget: Budget): void {
  let fence: OpenFence | null = null;
  let comment: OpenBlock | null = null;
  let items: number[] = [];
  let quoted = 0;
  let paragraph = false;
  let last = 0;
  for (const line of lines) {
    const open: OpenBlock | null = fence ?? comment;
    if (budget.stops("fences", line.start)) {
      if (open) blank(open.from, line.start, out);
      return;
    }
    if (open) {
      const { quotes, at } = quotesAt(text, line, open.quotes);
      const lead = indentAt(text, at, line.end, 0);
      const empty = lead.at === line.end;
      if (quotes === open.quotes && (empty || lead.col >= open.base)) {
        if (fence) {
          const close = !empty && lead.col - fence.base <= 3 && fenceAt(text, lead.at, line.end);
          if (
            close &&
            close.char === fence.char &&
            close.size >= fence.size &&
            isBlank(text, close.rest, line.end)
          ) {
            blank(fence.from, line.end, out);
            fence = null;
          }
        } else if (text.slice(at, line.end).includes("-->")) {
          blank(open.from, line.end, out);
          comment = null;
        }
        last = line.end;
        continue;
      }
      blank(open.from, last, out);
      fence = null;
      comment = null;
    }
    last = line.end;
    const { quotes, at } = quotesAt(text, line, Number.POSITIVE_INFINITY);
    const lead = indentAt(text, at, line.end, 0);
    const empty = lead.at === line.end;
    const lazy = paragraph && !empty && !startsBlock(text, lead.at, line.end);
    if (lazy && quotes < quoted) continue;
    if (quotes !== quoted) {
      items = [];
      quoted = quotes;
      paragraph = false;
    }
    if (empty) {
      paragraph = false;
      continue;
    }
    if (lazy && paragraph && lead.col < (items[items.length - 1] ?? 0)) continue;
    while (items.length > 0 && lead.col < (items[items.length - 1] as number)) items.pop();
    const inner = containerOf(text, line, lead, items, paragraph);
    if (inner.at !== lead.at) paragraph = false;
    const near = inner.col - inner.base <= 3;
    if (near && text.startsWith("<!--", inner.at)) {
      if (text.slice(inner.at + 2, line.end).includes("-->")) blank(inner.at, line.end, out);
      else comment = { from: inner.at, quotes, base: inner.base };
      paragraph = false;
      continue;
    }
    const opened = near ? fenceAt(text, inner.at, line.end) : null;
    if (opened) {
      fence = { ...opened, from: line.start, quotes, base: inner.base };
      paragraph = false;
    } else if (near) {
      paragraph = !headingAt(text, inner.at, line.end);
    }
  }
  const open = fence ?? comment;
  if (open) blank(open.from, text.length, out);
}

function containerOf(
  text: string,
  line: Line,
  lead: Indent,
  items: number[],
  paragraph: boolean,
): Container {
  let base = items[items.length - 1] ?? 0;
  let { at, col } = lead;
  let interrupts = paragraph;
  while (col - base <= 3) {
    const marker = listMarkerEnd(text, at, line.end, interrupts);
    if (marker === -1) break;
    const markerCol = col + (marker - at);
    const after = indentAt(text, marker, line.end, markerCol);
    const content = after.at === line.end || after.col - markerCol > 4 ? markerCol + 1 : after.col;
    items.push(content);
    base = content;
    at = after.at;
    col = after.col;
    interrupts = false;
    if (content === markerCol + 1 && after.col !== content) break;
  }
  return { at, col, base };
}

export function backslashed(text: string, at: number): boolean {
  let count = 0;
  for (let i = at - 1; i >= 0 && text[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

export interface Run {
  readonly at: number;
  readonly size: number;
  readonly paragraph: number;
}

function blankInline(text: string, lines: readonly Line[], out: string[], budget: Budget): void {
  const runs: Run[] = [];
  const bySize = new Map<number, number[]>();
  const breaks = blockBreaks(text, lines, budget);
  let paragraph = 0;
  for (const line of lines) {
    if (budget.stops("spans", line.start)) return;
    while (paragraph < breaks.length && (breaks[paragraph] as number) <= line.start) paragraph++;
    for (let i = line.start; i < line.end; i++) {
      if (text[i] !== "`") continue;
      const at = i;
      while (i + 1 < line.end && text[i + 1] === "`") i++;
      const size = i - at + 1;
      const same = bySize.get(size) ?? [];
      same.push(runs.length);
      bySize.set(size, same);
      runs.push({ at, size, paragraph });
    }
  }
  const nextOfSize = new Map<number, number>();
  const closerOf = (k: number, size: number): Run | null => {
    const same = bySize.get(size);
    if (!same) return null;
    let p = nextOfSize.get(size) ?? 0;
    while (p < same.length && (same[p] as number) <= k) p++;
    nextOfSize.set(size, p);
    const closer = same[p] === undefined ? undefined : runs[same[p] as number];
    return closer && closer.paragraph === (runs[k] as Run).paragraph ? closer : null;
  };
  const none = text.length + 1;
  let comment = -1;
  let close = -1;
  let k = 0;
  let brk = 0;
  let i = 0;
  for (;;) {
    if (budget.stops("spans", i)) return;
    if (comment < i) {
      comment = text.indexOf("<!--", i);
      if (comment === -1 || comment >= budget.cut) comment = none;
    }
    while (k < runs.length && (runs[k] as Run).at < i) k++;
    const run = runs[k];
    if (run === undefined && comment === none) return;
    if (run !== undefined && run.at < comment) {
      const escaped = backslashed(text, run.at);
      const closer = closerOf(k, escaped ? run.size - 1 : run.size);
      if (closer === null || (escaped && run.size === 1)) {
        i = run.at + run.size;
        continue;
      }
      blank(escaped ? run.at + 1 : run.at, closer.at + closer.size, out);
      i = closer.at + closer.size;
      continue;
    }
    if (backslashed(text, comment)) {
      i = comment + 1;
      continue;
    }
    if (close !== none && close < comment + 2) {
      close = text.indexOf("-->", comment + 2);
      if (close === -1) close = none;
    }
    while (brk < breaks.length && (breaks[brk] as number) < comment) brk++;
    if (close !== none && (breaks[brk] ?? none) > close) {
      blank(comment, close + 3, out);
      i = close + 3;
      continue;
    }
    i = comment + 4;
  }
}

export function prefixEnd(text: string, line: Line): number {
  const { at } = quotesAt(text, line, Number.POSITIVE_INFINITY);
  let lead = indentAt(text, at, line.end, 0);
  for (;;) {
    const marker = listMarkerEnd(text, lead.at, line.end, false);
    if (marker === -1) break;
    lead = indentAt(text, marker, line.end, 0);
  }
  return lead.col <= 3 ? lead.at : -1;
}

export interface WithoutCode {
  readonly blocks: string;
  readonly prose: string;
}

export function withoutCodeIn(text: string, lines: readonly Line[], budget: Budget): WithoutCode {
  const out = text.split("");
  blankFences(text, lines, out, budget);
  if (budget.stoppedIn !== null) return { blocks: text, prose: text };
  const blocks = out.join("");
  blankInline(blocks, lines, out, budget);
  return { blocks, prose: out.join("") };
}

export function withoutCode(text: string): string {
  const budget = new Budget(text.length);
  const { prose } = withoutCodeIn(text, linesOf(text, budget), budget);
  budget.report();
  return prose;
}
