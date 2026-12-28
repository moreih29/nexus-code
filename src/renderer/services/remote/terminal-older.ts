import type { TerminalUpdate } from "../../../../packages/remote-protocol/src";
import type { IpcResult } from "../../../shared/ipc/result";
import { linesCutFromHead } from "../terminal/line-numbers";

export interface OlderPart {
  readonly rev: number;
  readonly text: string;
  readonly before?: number;
}

export interface OlderBlock {
  readonly id: number;
  readonly lines: readonly string[];
}

export const OLDER_BLOCK_LINES = 250;
export const MAX_OLDER_LINES = 10_000;
export const OLDER_AGAIN_MS = 3000;

const NONE: readonly OlderBlock[] = [];

function linesOf(text: string): string[] {
  return text === "" ? [] : text.replace(/\n$/, "").split("\n");
}

function firstLine(text: string): string {
  const end = text.indexOf("\n");
  return end < 0 ? text : text.slice(0, end);
}

type HeadMove =
  | { readonly gone: readonly string[] }
  | { readonly back: readonly string[] }
  | { readonly lost: true };

const STILL: HeadMove = { gone: [] };

export function headMove(
  before: string,
  after: string,
  { dropped = 0, start }: Pick<TerminalUpdate, "dropped" | "start">,
): HeadMove {
  if (dropped > 0) return { gone: linesOf(before.slice(0, dropped)) };
  const first = firstLine(before);
  if (start > first.length || first === firstLine(after)) return STILL;
  const was = before.split("\n");
  const now = after.split("\n");
  const cut = linesCutFromHead(was, now);
  if (cut > 0) return { gone: was.slice(0, cut) };
  return cut < 0 ? { back: now.slice(0, -cut) } : { lost: true };
}

export function withMove(
  blocks: readonly OlderBlock[],
  move: HeadMove,
): readonly OlderBlock[] | null {
  if ("lost" in move) return null;
  return "gone" in move ? withLines(blocks, move.gone) : withoutLines(blocks, move.back);
}

export function withLines(
  blocks: readonly OlderBlock[],
  added: readonly string[],
): readonly OlderBlock[] {
  if (added.length === 0) return blocks;
  const next = [...blocks];
  let id = (blocks.at(-1)?.id ?? -1) + 1;
  let at = 0;
  const last = next.at(-1);
  if (last && last.lines.length < OLDER_BLOCK_LINES) {
    at = OLDER_BLOCK_LINES - last.lines.length;
    next[next.length - 1] = { id: last.id, lines: [...last.lines, ...added.slice(0, at)] };
  }
  for (; at < added.length; at += OLDER_BLOCK_LINES) {
    next.push({ id: id++, lines: added.slice(at, at + OLDER_BLOCK_LINES) });
  }
  let count = next.reduce((sum, { lines }) => sum + lines.length, 0);
  while (count > MAX_OLDER_LINES) count -= next.shift()?.lines.length ?? count;
  return next;
}

function withoutLines(
  blocks: readonly OlderBlock[],
  back: readonly string[],
): readonly OlderBlock[] | null {
  const next = [...blocks];
  let left = back.length;
  while (left > 0) {
    const last = next.pop();
    if (!last) return null;
    const kept = Math.max(0, last.lines.length - left);
    const taken = last.lines.slice(kept);
    if (taken.some((line, i) => line !== back[left - taken.length + i])) return null;
    left -= taken.length;
    if (kept > 0) next.push({ id: last.id, lines: last.lines.slice(0, kept) });
  }
  return next;
}

export interface OlderLinesDeps {
  readonly fetch: (before?: number) => Promise<IpcResult<OlderPart>>;
  readonly show: (blocks: readonly OlderBlock[]) => void;
}

type Stage = "none" | "loading" | "shown" | "missing";

export class OlderLines {
  private stage: Stage = "none";
  private wanted = false;
  private ended = false;
  private rev = 0;
  private blocks = NONE;
  private moves: { readonly rev: number; readonly move: HeadMove }[] = [];
  private loaded: { readonly rev: number; readonly lines: readonly string[] } | null = null;
  private loadedAt = Number.NEGATIVE_INFINITY;
  private again: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: OlderLinesDeps) {}

  want(wanted: boolean): void {
    this.wanted = wanted;
    if (wanted) this.loadSoon();
    else if (this.stage === "shown") this.reset();
  }

  changed(update: TerminalUpdate, before: string, after: string): void {
    this.rev = update.rev;
    if (this.stage === "none" || this.stage === "missing") return;
    const move = headMove(before, after, update);
    if (this.stage === "loading") {
      if (move !== STILL) this.moves.push({ rev: update.rev, move });
      this.settle();
      return;
    }
    const blocks = withMove(this.blocks, move);
    if (blocks) this.put(blocks);
    else this.reset();
  }

  end(): void {
    this.ended = true;
    clearTimeout(this.again);
    this.put(NONE);
  }

  private loadSoon(): void {
    if (this.stage !== "none" || this.ended || !this.wanted || this.again) return;
    const wait = this.loadedAt + OLDER_AGAIN_MS - Date.now();
    if (wait <= 0) {
      void this.load();
      return;
    }
    this.again = setTimeout(() => {
      this.again = undefined;
      this.loadSoon();
    }, wait);
  }

  private async load(): Promise<void> {
    this.stage = "loading";
    this.loadedAt = Date.now();
    this.moves = [];
    this.loaded = null;
    const parts: string[] = [];
    let rev = 0;
    let before: number | undefined;
    do {
      const result = await this.deps.fetch(before);
      if (this.ended) return;
      if (!result.ok) {
        this.stage = result.kind === "unsupported" ? "missing" : "none";
        this.loadSoon();
        return;
      }
      if (before === undefined) rev = result.value.rev;
      parts.unshift(result.value.text);
      before = result.value.before;
    } while (before !== undefined);
    this.loaded = { rev, lines: linesOf(parts.join("")) };
    this.settle();
  }

  private settle(): void {
    const loaded = this.loaded;
    if (!loaded || this.rev < loaded.rev) return;
    this.loaded = null;
    let blocks: readonly OlderBlock[] | null = withLines(NONE, loaded.lines);
    for (const { rev, move } of this.moves) {
      if (rev > loaded.rev) blocks = blocks && withMove(blocks, move);
    }
    this.moves = [];
    this.stage = "shown";
    if (blocks && this.wanted) this.put(blocks);
    else this.reset();
  }

  private put(blocks: readonly OlderBlock[]): void {
    if (blocks === this.blocks) return;
    this.blocks = blocks;
    this.deps.show(blocks);
  }

  private reset(): void {
    this.stage = "none";
    this.put(NONE);
    this.loadSoon();
  }
}
