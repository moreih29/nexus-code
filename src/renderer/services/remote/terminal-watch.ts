import type { TerminalCaret, TerminalUpdate } from "../../../../packages/remote-protocol/src";
import type { TerminalController } from "../terminal/types";

export type TerminalChange = Omit<TerminalUpdate, "watchId" | "rev">;

export const UPDATES_PER_SECOND = 4;

export const MAX_TEXT_BYTES = 512 * 1024;

const encoder = new TextEncoder();

function wireBytes(text: string): number {
  return encoder.encode(JSON.stringify(text)).length;
}

export function fitText(text: string, maxBytes = MAX_TEXT_BYTES): string {
  let shown = text;
  while (wireBytes(shown) > maxBytes) {
    const cut = shown.slice(Math.floor(shown.length / 4));
    const line = cut.indexOf("\n");
    shown = line >= 0 ? cut.slice(line + 1) : cut;
  }
  return shown;
}

export interface Screen {
  text: string;
  caret?: TerminalCaret;
}

export function fitScreen(screen: Screen, maxBytes = MAX_TEXT_BYTES): Screen {
  const text = fitText(screen.text, maxBytes);
  if (text === screen.text) return screen;
  const cut = screen.text.slice(0, screen.text.length - text.length);
  const line = (screen.caret?.line ?? -1) - (cut.split("\n").length - 1);
  return screen.caret && cut.endsWith("\n") && line >= 0
    ? { text, caret: { line, column: screen.caret.column } }
    : { text };
}

function sameCaret(a: TerminalCaret | undefined, b: TerminalCaret | undefined): boolean {
  return a?.line === b?.line && a?.column === b?.column;
}

export function screenChange(was: Screen, now: Screen, scrolls = false): TerminalChange | null {
  const text = scrolls ? scrolledChange(was.text, now.text) : textChange(was.text, now.text);
  if (!text && sameCaret(was.caret, now.caret)) return null;
  const change = text ?? { start: was.text.length, text: "" };
  return now.caret ? { ...change, caret: now.caret } : change;
}

export function textChange(was: string, now: string): TerminalChange | null {
  if (was === now) return null;
  const max = Math.min(was.length, now.length);
  let start = 0;
  while (start < max && was.charCodeAt(start) === now.charCodeAt(start)) start++;
  const code = now.charCodeAt(start);
  if (start > 0 && code >= 0xdc00 && code <= 0xdfff) start--;
  return { start, text: now.slice(start) };
}

const SCROLL_PROBE_LINES = 3;
const MAX_SCROLL_PLACES = 20;

function firstLines(text: string, count: number): string {
  let end = 0;
  for (let i = 0; i < count; i++) {
    const at = text.indexOf("\n", end);
    if (at < 0) return "";
    end = at + 1;
  }
  return text.slice(0, end);
}

export function scrolledChange(was: string, now: string): TerminalChange | null {
  let best = textChange(was, now);
  const probe = firstLines(now, SCROLL_PROBE_LINES);
  if (!best || !probe) return best;
  let at = was.indexOf(`\n${probe}`);
  for (let places = 0; at >= 0 && places < MAX_SCROLL_PLACES; places++) {
    const dropped = at + 1;
    const change = textChange(was.slice(dropped), now) ?? { start: now.length, text: "" };
    if (change.text.length < best.text.length) best = { ...change, dropped };
    at = was.indexOf(`\n${probe}`, dropped);
  }
  return best;
}

export interface OlderText {
  text: string;
  before?: number;
}

const OLDER_KEPT_MS = 60_000;

interface Watch {
  older(before?: number): OlderText;
  stop(): void;
}

const watches = new Map<string, Watch>();

export function startTerminalWatch(
  watchId: string,
  controller: TerminalController,
  lines: number,
  push: (change: TerminalChange) => void,
  onGone: () => void,
  { ansi = false, scrolls = false }: { ansi?: boolean; scrolls?: boolean } = {},
): Screen {
  stopTerminalWatch(watchId);
  const reader = ansi ? controller.screenReader() : null;
  const whole = () => (ansi ? controller.readScreen(Infinity).text : controller.readText(Infinity));
  const read = () => fitScreen(reader?.read(lines) ?? { text: controller.readText(lines) });
  let sent = read();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = 0;

  const flush = () => {
    timer = null;
    last = Date.now();
    const now = read();
    const change = screenChange(sent, now, scrolls);
    sent = now;
    if (change) push(change);
  };
  let above = "";
  let forgetting: ReturnType<typeof setTimeout> | undefined;
  const older = (before?: number): OlderText => {
    clearTimeout(forgetting);
    if (before === undefined) {
      if (timer) clearTimeout(timer);
      flush();
      const all = whole();
      above = all.endsWith(sent.text) ? all.slice(0, all.length - sent.text.length) : "";
    }
    const left = above.slice(0, before);
    const text = fitText(left);
    const rest = left.length - text.length;
    if (rest === 0) above = "";
    else {
      forgetting = setTimeout(() => {
        above = "";
      }, OLDER_KEPT_MS);
    }
    return rest === 0 ? { text } : { text, before: rest };
  };
  let off: (() => void) | undefined;
  let ended = false;
  const stop = () => {
    ended = true;
    off?.();
    reader?.dispose();
    if (timer) clearTimeout(timer);
    clearTimeout(forgetting);
    if (watches.get(watchId)?.stop === stop) watches.delete(watchId);
  };
  watches.set(watchId, { older, stop });
  off = controller.onOutput((gone) => {
    if (gone) {
      stop();
      onGone();
      return;
    }
    if (timer) return;
    const wait = Math.max(0, last + 1000 / UPDATES_PER_SECOND - Date.now());
    timer = setTimeout(flush, wait);
  });
  if (ended) off();
  return sent;
}

export function olderTerminalText(watchId: string, before?: number): OlderText {
  const watch = watches.get(watchId);
  if (!watch) throw new Error("the terminal is not watched");
  return watch.older(before);
}

export function stopTerminalWatch(watchId: string): void {
  watches.get(watchId)?.stop();
}
