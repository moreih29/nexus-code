import { backslashed, blank, type Line, linesOf, scanBlocks } from "./link-text-blocks";
import { Budget } from "./link-text-scan";

interface Run {
  readonly at: number;
  readonly size: number;
  readonly paragraph: number;
}

const TAG =
  /<(?:[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?|\/[A-Za-z][A-Za-z0-9-]*\s*)>/y;

class Ahead {
  private readonly found = new Map<string, number>();

  constructor(
    private readonly text: string,
    private readonly none: number,
  ) {}

  next(token: string, from: number): number {
    const known = this.found.get(token);
    if (known !== undefined && (known === this.none || known >= from)) return known;
    const at = this.text.indexOf(token, from);
    const next = at === -1 ? this.none : at;
    this.found.set(token, next);
    return next;
  }
}

function lastBefore(sorted: readonly number[], at: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((sorted[mid] as number) < at) low = mid + 1;
    else high = mid;
  }
  return low === 0 ? -1 : (sorted[low - 1] as number);
}

function inDestination(
  text: string,
  at: number,
  from: number,
  brackets: readonly number[],
): boolean {
  let i = at - 1;
  while (i >= 0 && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r"))
    i--;
  return text[i] === "(" && text[i - 1] === "]" && lastBefore(brackets, i - 1) >= from;
}

function htmlEnd(text: string, at: number, ahead: Ahead): number {
  if (text.startsWith("<!--", at)) {
    const close = ahead.next("-->", at + 2);
    return close + 3;
  }
  if (text.startsWith("<?", at)) return ahead.next("?>", at + 2) + 2;
  if (text.startsWith("<![CDATA[", at)) return ahead.next("]]>", at + 9) + 3;
  if (text[at + 1] === "!" && /[A-Za-z]/.test(text[at + 2] ?? ""))
    return ahead.next(">", at + 2) + 1;
  TAG.lastIndex = at;
  return TAG.test(text) ? TAG.lastIndex : -1;
}

function codeRuns(text: string, lines: readonly Line[], breaks: readonly number[], budget: Budget) {
  const runs: Run[] = [];
  const bySize = new Map<number, number[]>();
  let paragraph = 0;
  for (const line of lines) {
    if (budget.stops("spans", line.start)) return null;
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
  return { runs, closerOf };
}

function blankInline(
  text: string,
  lines: readonly Line[],
  breaks: readonly number[],
  out: string[],
  budget: Budget,
): void {
  const code = codeRuns(text, lines, breaks, budget);
  if (code === null) return;
  const { runs, closerOf } = code;
  const none = text.length + 1;
  const ahead = new Ahead(text, none);
  const brackets: number[] = [];
  for (let at = text.indexOf("["); at !== -1 && at < budget.cut; at = text.indexOf("[", at + 1))
    if (!backslashed(text, at)) brackets.push(at);
  let tag = -1;
  let k = 0;
  let brk = 0;
  let i = 0;
  for (;;) {
    if (budget.stops("spans", i)) return;
    if (tag < i) {
      tag = text.indexOf("<", i);
      if (tag === -1 || tag >= budget.cut) tag = none;
    }
    while (k < runs.length && (runs[k] as Run).at < i) k++;
    const run = runs[k];
    if (run === undefined && tag === none) return;
    if (run !== undefined && run.at < tag) {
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
    i = tag + 1;
    while (brk < breaks.length && (breaks[brk] as number) <= tag) brk++;
    const from = brk === 0 ? 0 : (breaks[brk - 1] as number);
    if (backslashed(text, tag) || inDestination(text, tag, from, brackets)) continue;
    const end = htmlEnd(text, tag, ahead);
    if (end === -1 || end > none || (breaks[brk] ?? none) < end) continue;
    blank(tag, end, out);
    i = end;
  }
}

export function withoutSpansIn(
  blocks: string,
  lines: readonly Line[],
  breaks: readonly number[],
  budget: Budget,
): string {
  const out = blocks.split("");
  blankInline(blocks, lines, breaks, out, budget);
  return out.join("");
}

export function withoutCode(text: string): string {
  const budget = new Budget(text.length);
  const lines = linesOf(text, budget);
  const scanned = scanBlocks(text, lines, budget);
  const prose = scanned ? withoutSpansIn(scanned.blocks, lines, scanned.breaks, budget) : text;
  budget.report();
  return prose;
}
