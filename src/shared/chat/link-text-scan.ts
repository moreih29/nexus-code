const ESCAPED = /\\([!-/:-@[-`{-~])/g;
const ESCAPABLE = /^[!-/:-@[-`{-~]$/;
const ENTITY = /&(#[xX][0-9A-Fa-f]{1,6}|#\d{1,7}|[A-Za-z]{2,8});/g;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const LINE_ANCHOR = /#L\d+(?:-L?\d+)?$/i;
const LINE_SUFFIX = /:\d+(?::\d+)?$/;

export const AUTOLINK = /<((?:file:|[A-Za-z]:[\\/]|\/(?![A-Za-z][\w-]*>))[^<>\s]+)>/g;
export const HTML_ATTRIBUTE = /\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
export const CODE = /`([^`\n]+)`/g;
const WINDOWS_PATH_TARGET = /^(?:[A-Za-z]:[\\/]|[\\/]{2})/;
const MAX_PAREN_DEPTH = 32;
export const MAX_LABEL = 999;

export const LINK_TEXT_TIME_LIMIT_MS = 5000;
const CHECK_EVERY = 1024;

function entity(name: string): string | undefined {
  if (name.startsWith("#")) {
    const hex = name[1] === "x" || name[1] === "X";
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : undefined;
  }
  return NAMED_ENTITIES[name];
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function withoutLineTail(href: string): string {
  const anchored = href.replace(LINE_ANCHOR, "");
  const tail = LINE_SUFFIX.exec(anchored);
  return tail && /[./\\]/.test(anchored.slice(0, tail.index))
    ? anchored.slice(0, tail.index)
    : anchored;
}

function bareTarget(written: string): string {
  const trimmed = written.trim();
  return trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1) : trimmed;
}

function withEntities(text: string): string {
  return text.replace(ENTITY, (all, name: string) => entity(name) ?? all);
}

export function isWindowsPathTarget(written: string): boolean {
  return WINDOWS_PATH_TARGET.test(bareTarget(written));
}

export function commonMarkDestination(written: string): string {
  let href = written.trim().replace(ESCAPED, "$1");
  if (href.startsWith("<") && href.endsWith(">")) href = href.slice(1, -1);
  return withEntities(href);
}

export function linkDestination(written: string): string {
  if (isWindowsPathTarget(written)) return withEntities(bareTarget(written));
  return commonMarkDestination(written);
}

export function linkHrefOf(target: string): string {
  return withoutLineTail(bareTarget(target));
}

export function cleanLinkHref(raw: string): string {
  return withoutLineTail(decoded(linkDestination(raw)).replace(/\\/g, "/"));
}

export interface ExtractionLimit {
  readonly ms?: number;
  readonly now?: () => number;
  readonly every?: number;
}

let writeStop: (line: string) => void = (line) => console.warn(line);

export function logLinkTextStops(write: (line: string) => void): void {
  writeStop = write;
}

export class Budget {
  cut: number;
  stoppedIn: string | null = null;
  private stoppedAt = 0;
  private steps = 0;
  private readonly now: () => number;
  private readonly ms: number;
  private readonly every: number;
  private readonly started: number;

  constructor(
    readonly length: number,
    limit: ExtractionLimit = {},
  ) {
    this.cut = length;
    this.now = limit.now ?? (() => performance.now());
    this.ms = limit.ms ?? LINK_TEXT_TIME_LIMIT_MS;
    this.every = Math.max(1, limit.every ?? CHECK_EVERY);
    this.started = this.now();
  }

  private late(): boolean {
    if (this.stoppedIn !== null) return true;
    if (++this.steps < this.every) return false;
    this.steps = 0;
    return this.now() - this.started > this.ms;
  }

  stops(pass: string, at: number): boolean {
    if (at >= this.cut) return true;
    if (!this.late()) return false;
    this.cut = at;
    this.stop(pass, at);
    return true;
  }

  private stop(pass: string, at: number): void {
    if (this.stoppedIn !== null) return;
    this.stoppedIn = pass;
    this.stoppedAt = at;
  }

  ends(pass: string): boolean {
    if (!this.late()) return false;
    this.stop(pass, this.length);
    return true;
  }

  report(): void {
    if (this.stoppedIn === null) return;
    const ms = Math.round(this.now() - this.started);
    writeStop(
      `link text: stopped after ${ms} ms in the ${this.stoppedIn} pass at ${this.stoppedAt} of ${this.length} characters`,
    );
  }
}

export function escapedAt(text: string, at: number): boolean {
  return text[at] === "\\" && at + 1 < text.length && ESCAPABLE.test(text[at + 1] as string);
}

export function lineEndAt(text: string, at: number): number {
  if (text[at] === "\n") return 1;
  if (text[at] === "\r") return text[at + 1] === "\n" ? 2 : 1;
  return 0;
}

function skipWhitespace(text: string, at: number, limit: number): number {
  let i = at;
  let lines = 0;
  while (i < limit) {
    const c = text[i];
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    const end = lineEndAt(text, i);
    if (end === 0 || lines > 0) break;
    lines++;
    i += end;
  }
  return Math.min(i, limit);
}

function skipSpaces(text: string, at: number, limit: number): number {
  let i = at;
  while (i < limit && (text[i] === " " || text[i] === "\t")) i++;
  return i;
}

function endsLine(text: string, at: number, limit: number): boolean {
  return at >= limit || lineEndAt(text, at) > 0;
}

interface ScannedTarget {
  readonly written: string;
  readonly start: number;
  readonly end: number;
}

function scanTarget(text: string, at: number, limit: number): ScannedTarget | null {
  if (text[at] === "<") {
    for (let i = at + 1; i < limit; i++) {
      if (escapedAt(text, i)) {
        i++;
        continue;
      }
      const c = text[i];
      if (c === "\n" || c === "\r" || c === "<") return null;
      if (c === ">") return { written: text.slice(at, i + 1), start: at, end: i + 1 };
    }
    return null;
  }
  let depth = 0;
  let i = at;
  while (i < limit) {
    if (escapedAt(text, i)) {
      i += 2;
      continue;
    }
    const c = text[i] as string;
    if (c <= " " || c === "\x7f") break;
    if (c === "(") {
      depth++;
      if (depth > MAX_PAREN_DEPTH) return null;
    } else if (c === ")") {
      if (depth === 0) break;
      depth--;
    }
    i++;
  }
  if (depth !== 0 || i === at) return null;
  const end = Math.min(i, limit);
  return { written: text.slice(at, end), start: at, end };
}

function scanTitle(text: string, at: number, limit: number): number | null {
  const open = text[at];
  if (open !== '"' && open !== "'" && open !== "(") return null;
  const close = open === "(" ? ")" : open;
  let blank = false;
  for (let i = at + 1; i < limit; i++) {
    if (escapedAt(text, i)) {
      i++;
      blank = false;
      continue;
    }
    const c = text[i];
    if (c === close) return i + 1;
    const end = lineEndAt(text, i);
    if (end > 0) {
      if (blank) return null;
      blank = true;
      i += end - 1;
    } else if (c !== " " && c !== "\t") blank = false;
  }
  return null;
}

export function inlineTargetAt(
  text: string,
  at: number,
  limit: number = text.length,
): ScannedTarget | null {
  const start = skipWhitespace(text, at, limit);
  if (text[start] === ")") return null;
  const target = scanTarget(text, start, limit);
  if (!target) return null;
  const gap = skipWhitespace(text, target.end, limit);
  if (gap < limit && text[gap] === ")") return { ...target, end: gap + 1 };
  if (gap === target.end) return null;
  const titled = scanTitle(text, gap, limit);
  if (titled === null) return null;
  const after = skipWhitespace(text, titled, limit);
  return after < limit && text[after] === ")" ? { ...target, end: after + 1 } : null;
}

export function definitionTargetAt(text: string, at: number): ScannedTarget | null {
  const target = scanTarget(text, skipWhitespace(text, at, text.length), text.length);
  if (!target) return null;
  const next = text[target.end];
  return next === undefined || /\s/.test(next) ? target : null;
}

interface DefinitionEnd {
  readonly target: ScannedTarget;
  readonly end: number;
}

export function definitionEndAt(text: string, at: number, limit: number): DefinitionEnd | null {
  const target = scanTarget(text, skipWhitespace(text, at, limit), limit);
  if (!target) return null;
  const rest = skipSpaces(text, target.end, limit);
  if (endsLine(text, rest, limit)) {
    const next = skipWhitespace(text, rest, limit);
    const titled = next > rest ? scanTitle(text, next, limit) : null;
    if (titled !== null) {
      const after = skipSpaces(text, titled, limit);
      if (endsLine(text, after, limit)) return { target, end: after };
    }
    return { target, end: rest };
  }
  if (rest === target.end) return null;
  const titled = scanTitle(text, rest, limit);
  if (titled === null) return null;
  const after = skipSpaces(text, titled, limit);
  return endsLine(text, after, limit) ? { target, end: after } : null;
}

export function labelEndAt(text: string, at: number, end: number): number {
  let units = 0;
  for (let i = at + 1; i < end; i++) {
    const c = text[i];
    if (c === "]") return units > 0 ? i : -1;
    if (c === "[" || ++units > MAX_LABEL) return -1;
    if (c === "\\" && i + 1 < end) i++;
  }
  return -1;
}
