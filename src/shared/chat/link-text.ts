import {
  backslashed,
  blockBreaks,
  type Line,
  linesOf,
  prefixEnd,
  withoutCodeIn,
} from "./link-text-blocks";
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
  lineEndAt,
  MAX_LABEL,
} from "./link-text-scan";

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
}

function labelEndAt(text: string, at: number, end: number): number {
  let units = 0;
  for (let i = at + 1; i < end; i++) {
    const c = text[i];
    if (c === "]") return units > 0 ? i : -1;
    if (c === "[" || ++units > MAX_LABEL) return -1;
    if (c === "\\" && i + 1 < end) i++;
  }
  return -1;
}

function definitionsIn(
  prose: string,
  lines: readonly Line[],
  breaks: readonly number[],
  budget: Budget,
): Definitions {
  const targets = new Map<string, string>();
  const spans: [number, number][] = [];
  let brk = 0;
  let covered = -1;
  let defined = -2;
  for (const [n, line] of lines.entries()) {
    if (budget.stops("definitions", line.start)) break;
    if (n <= covered) continue;
    while (brk < breaks.length && (breaks[brk] as number) < line.start) brk++;
    const opens = n === 0 || breaks[brk] === line.start || defined === n - 1;
    if (!opens) continue;
    const at = prefixEnd(prose, line);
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
  }
  return { targets, spans };
}

function inlineLinksIn(
  prose: string,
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
    if (inactive || prose[i + 1] !== "(") continue;
    const limit = Math.min(breaks[brk] ?? prose.length, budget.cut);
    const target = inlineTargetAt(prose, i + 2, limit);
    if (!target) continue;
    if (image)
      while (links.length > 0 && (links[links.length - 1] as WrittenLink).at > open) links.pop();
    else floor = openers.length;
    links.push({ written: target.written, image, at: i });
    i = target.end - 1;
  }
  return links;
}

function labelAfter(prose: string, at: number, end: number): number {
  for (let j = at; j < end; j++) {
    const c = prose[j];
    if (c === "\\" && j + 1 < end && lineEndAt(prose, j + 1) === 0) {
      j++;
      continue;
    }
    if (c === "]") return j;
    if (c === "[" || c === "\n" || c === "\r") return -1;
  }
  return -1;
}

function referencesIn(
  prose: string,
  definitions: Definitions,
  links: WrittenLink[],
  budget: Budget,
): void {
  if (definitions.targets.size === 0) return;
  const end = budget.cut;
  let open = -1;
  let within = 0;
  for (let i = 0; i < end; i++) {
    if (budget.ends("references")) return;
    const c = prose[i];
    if (c === "\\" && i + 1 < end && lineEndAt(prose, i + 1) === 0) {
      i++;
      continue;
    }
    if (c === "[") {
      open = i;
      continue;
    }
    if (c !== "]") {
      if (c === "\n" || c === "\r") open = -1;
      continue;
    }
    const from = open;
    open = -1;
    if (from === -1 || i === from + 1) continue;
    let stop = i + 1;
    let second: string | undefined;
    if (prose[i + 1] === "[") {
      const close = labelAfter(prose, i + 2, end);
      if (close !== -1) {
        second = prose.slice(i + 2, close);
        stop = close + 1;
      }
    }
    const first = prose.slice(from + 1, i);
    const image = prose[from - 1] === "!";
    const at = image ? from - 1 : from;
    i = stop - 1;
    while (
      within < definitions.spans.length &&
      (definitions.spans[within] as [number, number])[1] <= at
    ) {
      within++;
    }
    if ((definitions.spans[within]?.[0] ?? Number.POSITIVE_INFINITY) <= at) continue;
    if (second === undefined && prose[stop] === "(") continue;
    const label = referenceLabel(second ? second : first);
    const written = definitions.targets.get(label);
    if (written !== undefined) links.push({ written, image, at });
  }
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

function extract(text: string, html: boolean, budget: Budget): Extraction {
  const lines = linesOf(text, budget);
  const { blocks, prose } =
    html || budget.stoppedIn !== null
      ? { blocks: text, prose: text }
      : withoutCodeIn(text, lines, budget);
  if (budget.stoppedIn !== null) return { prose, links: [], safe: 0 };
  const breaks = blockBreaks(blocks, lines, budget);
  const definitions = definitionsIn(prose, lines, breaks, budget);
  const links = inlineLinksIn(prose, breaks, definitions, budget);
  referencesIn(prose, definitions, links, budget);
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
