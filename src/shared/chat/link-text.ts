import { backslashed, blank, type Line, linesOf, scanBlocks } from "./link-text-blocks";
import {
  AUTOLINK,
  Budget,
  CODE,
  cleanLinkHref,
  definitionEndAt,
  type ExtractionLimit,
  escapedAt,
  HTML_ATTRIBUTE,
  inlineTargetAt,
  labelEndAt,
  MAX_LABEL,
} from "./link-text-scan";
import { withoutSpansIn } from "./link-text-spans";

export function referenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

export interface WrittenLink {
  readonly written: string;
  readonly image: boolean;
  readonly at: number;
}

interface Definitions {
  readonly targets: Map<string, string>;
  readonly spans: [number, number][];
  readonly after: number[];
}

function definitionsIn(
  prose: string,
  lines: readonly Line[],
  breaks: readonly number[],
  content: Int32Array,
  budget: Budget,
): Definitions {
  const targets = new Map<string, string>();
  const spans: [number, number][] = [];
  const after: number[] = [];
  let brk = 0;
  let covered = -1;
  let defined = -2;
  for (const [n, line] of lines.entries()) {
    if (budget.stops("definitions", line.start)) break;
    if (n <= covered) continue;
    while (brk < breaks.length && (breaks[brk] as number) < line.start) brk++;
    const opens = n === 0 || breaks[brk] === line.start || defined === n - 1;
    if (!opens) continue;
    const at = content[n] as number;
    if (at === -1 || prose[at] !== "[") continue;
    const close = labelEndAt(prose, at, line.end);
    if (close === -1 || prose[close + 1] !== ":") continue;
    const label = referenceLabel(prose.slice(at + 1, close));
    if (label === "") continue;
    const next = breaks[brk] === line.start ? breaks[brk + 1] : breaks[brk];
    const found = definitionEndAt(prose, close + 2, Math.min(next ?? prose.length, budget.cut));
    if (!found) continue;
    spans.push([at, found.end]);
    if (!targets.has(label)) targets.set(label, found.target.written);
    covered = n;
    while (covered + 1 < lines.length && (lines[covered] as Line).end < found.end) covered++;
    defined = covered;
    const following = lines[covered + 1];
    if (following) after.push(following.start);
  }
  return { targets, spans, after };
}

function referenceAt(
  label: string,
  text: string,
  close: number,
  limit: number,
  definitions: Definitions,
): { written: string; end: number } | null {
  const plain = label.length <= MAX_LABEL && !/[[\]]/.test(label.replace(/\\./g, ""));
  const first = plain ? definitions.targets.get(referenceLabel(label)) : undefined;
  if (text[close + 1] !== "[")
    return first === undefined ? null : { written: first, end: close + 1 };
  const second = labelEndAt(text, close + 1, Math.min(limit, close + 2 + MAX_LABEL));
  if (second !== -1) {
    const written = definitions.targets.get(referenceLabel(text.slice(close + 2, second)));
    if (written !== undefined) return { written, end: second + 1 };
  }
  if (first !== undefined && text[close + 2] === "]") return { written: first, end: close + 3 };
  return null;
}

function inlineLinksIn(
  prose: string,
  plain: string,
  breaks: readonly number[],
  definitions: Definitions,
  budget: Budget,
): WrittenLink[] {
  const links: WrittenLink[] = [];
  const openers: number[] = [];
  let floor = 0;
  let span = 0;
  let brk = 0;
  for (let i = 0; i < prose.length; i++) {
    if (budget.stops("links", i)) break;
    while (
      span < definitions.spans.length &&
      (definitions.spans[span] as [number, number])[1] <= i
    ) {
      span++;
    }
    const definition = definitions.spans[span];
    if (definition && i >= definition[0]) {
      openers.length = 0;
      floor = 0;
      i = definition[1] - 1;
      continue;
    }
    if (brk < breaks.length && (breaks[brk] as number) <= i) {
      while (brk < breaks.length && (breaks[brk] as number) <= i) brk++;
      openers.length = 0;
      floor = 0;
    }
    const c = prose[i];
    if (c === "\\") {
      if (escapedAt(prose, i)) i++;
      continue;
    }
    if (c === "!" && prose[i + 1] === "[") {
      openers.push(i);
      i++;
      continue;
    }
    if (c === "[") {
      openers.push(i);
      continue;
    }
    if (c !== "]") continue;
    const open = openers.pop();
    if (open === undefined) continue;
    const image = prose[open] === "!";
    const inactive = !image && openers.length < floor;
    if (floor > openers.length) floor = openers.length;
    if (inactive) continue;
    const limit = Math.min(breaks[brk] ?? prose.length, budget.cut);
    const inline = prose[i + 1] === "(" ? inlineTargetAt(prose, i + 2, limit) : null;
    const label = plain.slice(image ? open + 2 : open + 1, i);
    const found = inline
      ? { written: inline.written, end: inline.end }
      : referenceAt(label, prose, i, limit, definitions);
    if (!found) continue;
    if (image)
      while (links.length > 0 && (links[links.length - 1] as WrittenLink).at > open) links.pop();
    else floor = openers.length;
    links.push({ written: found.written, image, at: i });
    i = found.end - 1;
  }
  return links;
}

interface Extraction {
  readonly prose: string;
  readonly links: WrittenLink[];
  readonly safe: number;
}

function safeEnd(budget: Budget, breaks: readonly number[]): number {
  if (budget.cut >= budget.length) return Number.POSITIVE_INFINITY;
  let safe = 0;
  for (const at of breaks) {
    if (at > budget.cut) break;
    safe = at;
  }
  return safe;
}

function withoutDefinitions(blocks: string, definitions: Definitions): string {
  if (definitions.spans.length === 0) return blocks;
  const out = blocks.split("");
  for (const [from, to] of definitions.spans) blank(from, to, out);
  return out.join("");
}

function extract(text: string, html: boolean, budget: Budget): Extraction {
  const lines = linesOf(text, budget);
  const scanned = budget.stoppedIn === null ? scanBlocks(text, lines, budget) : null;
  if (scanned === null) return { prose: text, links: [], safe: 0 };
  const blocks = html ? text : scanned.blocks;
  const definitions = definitionsIn(blocks, lines, scanned.breaks, scanned.content, budget);
  const plain = withoutDefinitions(blocks, definitions);
  const breaks = [...new Set([...scanned.breaks, ...definitions.after])].sort((a, b) => a - b);
  const prose = html ? plain : withoutSpansIn(plain, lines, breaks, budget);
  if (budget.stoppedIn !== null) return { prose, links: [], safe: 0 };
  const links = inlineLinksIn(prose, plain, breaks, definitions, budget);
  const safe = safeEnd(budget, breaks);
  return {
    prose,
    safe,
    links: links.filter((link) => link.at < safe).sort((a, b) => a.at - b.at),
  };
}

export function writtenLinksIn(text: string, limit?: ExtractionLimit): WrittenLink[] {
  const budget = new Budget(text.length, limit);
  const { links } = extract(text, false, budget);
  budget.report();
  return links;
}

export interface LinkTextOptions {
  readonly html?: boolean;
  readonly code?: (written: string) => boolean;
  readonly limit?: ExtractionLimit;
}

function targetsIn(
  text: string,
  { html = false, code }: LinkTextOptions,
  budget: Budget,
): string[] {
  const { prose, links, safe } = extract(text, html, budget);
  const targets = links.map((link) => link.written);
  for (const match of prose.matchAll(AUTOLINK)) {
    if (match.index >= safe || budget.ends("autolinks")) break;
    if (backslashed(prose, match.index)) continue;
    targets.push(match[1] as string);
  }
  if (html) {
    for (const match of text.matchAll(HTML_ATTRIBUTE)) {
      if (budget.ends("attributes")) break;
      targets.push(match[1] ?? match[2] ?? "");
    }
  }
  if (code) {
    for (const match of text.matchAll(CODE)) {
      if (budget.ends("code")) break;
      const written = match[1] as string;
      if (code(written)) targets.push(written);
    }
  }
  return targets.filter((target) => target !== "");
}

export function linkTargetsIn(text: string, options: LinkTextOptions = {}): string[] {
  const budget = new Budget(text.length, options.limit);
  const targets = targetsIn(text, options, budget);
  budget.report();
  return targets;
}

export function sameLinkHref(a: string, b: string): boolean {
  const cleaned = cleanLinkHref(a);
  return cleaned !== "" && cleaned === cleanLinkHref(b);
}

export function linkTargetSet(text: string, options: LinkTextOptions = {}): ReadonlySet<string> {
  const budget = new Budget(text.length, options.limit);
  const written = new Set<string>();
  const targets = new Set<string>();
  for (const target of targetsIn(text, options, budget)) {
    if (written.has(target)) continue;
    if (budget.ends("targets")) break;
    written.add(target);
    const cleaned = cleanLinkHref(target);
    if (cleaned !== "") targets.add(cleaned);
  }
  budget.report();
  return targets;
}

export function linksTo(targets: ReadonlySet<string>, href: string): boolean {
  const wanted = cleanLinkHref(href);
  return wanted !== "" && targets.has(wanted);
}

export function textLinksTo(text: string, href: string, options: LinkTextOptions = {}): boolean {
  return linksTo(linkTargetSet(text, options), href);
}

export function isHtmlFile(path: string): boolean {
  return /\.x?html?$/i.test(path);
}
