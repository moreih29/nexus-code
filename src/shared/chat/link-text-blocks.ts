import {
  type HtmlStart,
  htmlBlockAt,
  htmlEndsIn,
  ruleTailFrom,
  setextUnderlineAt,
  thematicBreakAt,
} from "./link-text-html";
import { type Budget, definitionEndAt, labelEndAt } from "./link-text-scan";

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
  if (interrupts && isBlank(text, i, end)) return -1;
  if (i === end) return i;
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

function startsBlock(text: string, at: number, end: number, lazy: boolean): boolean {
  const html = htmlBlockAt(text, at, end);
  return (
    text[at] === ">" ||
    (html !== null && (lazy || html.interrupts)) ||
    thematicBreakAt(text, at, end) ||
    listMarkerEnd(text, at, end, !lazy) !== -1 ||
    fenceAt(text, at, end) !== null ||
    headingAt(text, at, end)
  );
}

export function backslashed(text: string, at: number): boolean {
  let count = 0;
  for (let i = at - 1; i >= 0 && text[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

interface Container {
  readonly quote: boolean;
  readonly content: number;
  fresh: boolean;
}

interface Leaf {
  readonly kind: "paragraph" | "fence" | "html" | "code";
  readonly from: number;
  readonly fence?: FenceRun;
  readonly html?: HtmlStart;
  readonly base: number;
}

export interface Blocks {
  readonly blocks: string;
  readonly breaks: number[];
  readonly content: Int32Array;
}

interface Cursor {
  at: number;
  col: number;
  base: number;
}

function takeQuote(text: string, lead: Indent, cursor: Cursor): void {
  cursor.at = lead.at + 1;
  cursor.col = lead.col + 1;
  cursor.base = cursor.col;
  if (text[cursor.at] === " " || (text[cursor.at] === "\t" && cursor.col % 4 === 3)) {
    cursor.at++;
    cursor.col++;
    cursor.base = cursor.col;
  } else if (text[cursor.at] === "\t") {
    cursor.base = cursor.col + 1;
  }
}

class BlockScanner {
  private readonly out: string[];
  private readonly breaks: number[] = [];
  private readonly content: Int32Array;
  private readonly stack: Container[] = [];
  private readonly quotes: number[] = [];
  private leaf: Leaf | null = null;
  private last = 0;
  private paragraphLine = 0;
  private interrupting = false;
  private hasText = false;

  constructor(
    private readonly text: string,
    private readonly lines: readonly Line[],
  ) {
    this.out = text.split("");
    this.content = new Int32Array(lines.length).fill(-1);
  }

  run(budget: Budget): Blocks | null {
    for (const [n, line] of this.lines.entries()) {
      if (budget.stops("fences", line.start)) return null;
      if (!this.line(n, line) && n > 0) this.breaks.push(line.start);
      this.last = line.end;
    }
    this.closeLeaf(this.text.length);
    return { blocks: this.out.join(""), breaks: this.breaks, content: this.content };
  }

  private closeLeaf(to: number): void {
    const leaf = this.leaf;
    if (leaf && (leaf.kind === "fence" || leaf.kind === "html")) blank(leaf.from, to, this.out);
    this.leaf = null;
  }

  private firstQuoteFrom(index: number): number {
    for (const at of this.quotes) if (at >= index) return at;
    return this.stack.length;
  }

  private match(line: Line, cursor: Cursor): number {
    const { text, stack } = this;
    let matched = 0;
    let lead = indentAt(text, cursor.at, line.end, cursor.col);
    while (matched < stack.length) {
      const container = stack[matched] as Container;
      if (lead.at === line.end) {
        const top = stack.length - 1;
        const fresh = (stack[top] as Container).fresh && top >= matched;
        const quote = Math.min(this.firstQuoteFrom(matched), fresh ? top : stack.length);
        if (quote > matched) cursor.base = (stack[quote - 1] as Container).content;
        return quote;
      }
      if (container.quote) {
        if (lead.col - cursor.base > 3 || text[lead.at] !== ">") return matched;
        takeQuote(text, lead, cursor);
        lead = indentAt(text, cursor.at, line.end, cursor.col);
      } else {
        if (lead.col < container.content) return matched;
        cursor.base = container.content;
      }
      matched++;
    }
    return matched;
  }

  private onlyDefinitions(before: number): boolean {
    const { text, lines, content } = this;
    const end = (lines[before - 1] as Line).end;
    let k = this.paragraphLine;
    while (k < before) {
      const at = content[k] as number;
      if (at < 0 || text[at] !== "[") return false;
      const close = labelEndAt(text, at, (lines[k] as Line).end);
      if (close === -1 || text[close + 1] !== ":" || text.slice(at + 1, close).trim() === "")
        return false;
      const found = definitionEndAt(text, close + 2, end);
      if (!found) return false;
      while (k < before && (lines[k] as Line).end < found.end) k++;
      k++;
    }
    return true;
  }

  private truncate(matched: number): void {
    this.stack.length = matched;
    while (this.quotes.length > 0 && (this.quotes[this.quotes.length - 1] as number) >= matched)
      this.quotes.pop();
  }

  private continues(n: number, line: Line, cursor: Cursor, matched: number): boolean | null {
    const { text, leaf } = this;
    const lead = indentAt(text, cursor.at, line.end, cursor.col);
    const empty = lead.at === line.end;
    const all = matched === this.stack.length;
    const rel = lead.col - cursor.base;
    if (!leaf) return null;
    if (leaf.kind === "fence" && all) {
      const fence = leaf.fence as FenceRun;
      const close = !empty && rel <= 3 ? fenceAt(text, lead.at, line.end) : null;
      if (
        close &&
        close.char === fence.char &&
        close.size >= fence.size &&
        isBlank(text, close.rest, line.end)
      ) {
        blank(leaf.from, line.end, this.out);
        this.leaf = null;
      }
      return false;
    }
    if (leaf.kind === "html" && all) {
      const html = leaf.html as HtmlStart;
      if (html.ends.length === 0 && empty) {
        this.closeLeaf(this.last);
        return false;
      }
      if (html.ends.length > 0 && htmlEndsIn(html, text, cursor.at, line.end)) {
        blank(leaf.from, line.end, this.out);
        this.leaf = null;
      }
      return false;
    }
    if (leaf.kind === "code" && all && (empty || rel >= 4)) {
      blank(lead.at, line.end, this.out);
      return false;
    }
    if (
      leaf.kind === "paragraph" &&
      !empty &&
      all &&
      rel <= 3 &&
      setextUnderlineAt(text, lead.at, line.end)
    ) {
      const heading = this.hasText || !this.onlyDefinitions(n);
      this.hasText = true;
      if (heading) {
        this.leaf = null;
        return false;
      }
    }
    if (leaf.kind === "paragraph" && !empty) {
      const lone = !all && rel <= 3 ? htmlBlockAt(text, lead.at, line.end) : null;
      if (lone?.interrupts === false) {
        this.leaf = { kind: "html", from: lead.at, html: lone, base: leaf.base };
        return false;
      }
      const interrupts = rel <= 3 && startsBlock(text, lead.at, line.end, !all);
      if (!interrupts) {
        this.content[n] = lead.at;
        return true;
      }
      this.interrupting = all;
    }
    this.closeLeaf(this.last);
    return null;
  }

  private line(n: number, line: Line): boolean {
    const { text, stack } = this;
    const cursor: Cursor = { at: line.start, col: 0, base: 0 };
    const matched = this.match(line, cursor);
    this.interrupting = false;
    const kept = this.continues(n, line, cursor, matched);
    if (kept !== null) return kept;
    this.truncate(matched);
    const interrupts = this.interrupting;
    let lead = indentAt(text, cursor.at, line.end, cursor.col);
    const tail = ruleTailFrom(text, cursor.at, line.end);
    while (lead.col - cursor.base <= 3 && lead.at < line.end) {
      if (text[lead.at] === ">") {
        this.quotes.push(stack.length);
        stack.push({ quote: true, content: 0, fresh: false });
        takeQuote(text, lead, cursor);
        lead = indentAt(text, cursor.at, line.end, cursor.col);
        continue;
      }
      if (lead.at >= tail && thematicBreakAt(text, lead.at, line.end)) break;
      const marker = listMarkerEnd(text, lead.at, line.end, interrupts);
      if (marker === -1) break;
      const markerCol = lead.col + (marker - lead.at);
      const after = indentAt(text, marker, line.end, markerCol);
      const spaced = after.at !== line.end && after.col - markerCol > 4;
      const content = after.at === line.end || spaced ? markerCol + 1 : after.col;
      stack.push({ quote: false, content, fresh: after.at === line.end });
      cursor.base = content;
      if (spaced) {
        cursor.at = marker;
        cursor.col = markerCol;
      } else {
        cursor.at = after.at;
        cursor.col = after.col;
      }
      lead = indentAt(text, cursor.at, line.end, cursor.col);
      if (spaced) break;
    }
    const top = stack[stack.length - 1];
    if (top && lead.at < line.end) top.fresh = false;
    this.open(n, line, lead, cursor.base);
    return false;
  }

  private open(n: number, line: Line, lead: Indent, base: number): void {
    const { text } = this;
    if (lead.at === line.end) return;
    if (lead.col - base >= 4) {
      blank(lead.at, line.end, this.out);
      this.leaf = { kind: "code", from: lead.at, base };
      return;
    }
    const fence = fenceAt(text, lead.at, line.end);
    if (fence) {
      this.leaf = { kind: "fence", from: line.start, fence, base };
      return;
    }
    const html = htmlBlockAt(text, lead.at, line.end);
    if (html) {
      if (html.ends.length > 0 && htmlEndsIn(html, text, lead.at, line.end))
        blank(lead.at, line.end, this.out);
      else this.leaf = { kind: "html", from: lead.at, html, base };
      return;
    }
    if (thematicBreakAt(text, lead.at, line.end) || headingAt(text, lead.at, line.end)) return;
    this.leaf = { kind: "paragraph", from: lead.at, base };
    this.content[n] = lead.at;
    this.paragraphLine = n;
    this.hasText = false;
  }
}

export function scanBlocks(text: string, lines: readonly Line[], budget: Budget): Blocks | null {
  return new BlockScanner(text, lines).run(budget);
}
