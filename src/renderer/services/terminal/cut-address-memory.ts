import type { AnsiBufferLike } from "./buffer-ansi";
import { type WrappedLine, wrappedLine } from "./buffer-rows";
import type { Disposable, MarkerLike, TerminalLike } from "./controller-types";
import { cutAddressFrom, MAX_CUT_ROWS, type RowPart } from "./cut-addresses";
import { cursorRow } from "./keep-cursor";

interface Part {
  readonly line: string;
  readonly from: number;
  readonly to: number;
}

type Address = readonly Part[];

interface Place {
  readonly address: Address;
  readonly at: number;
}

const MAX_ADDRESSES = 500;

const memories = new WeakMap<object, CutAddressMemory>();

type LineAt = (away: number) => WrappedLine;

function linesAround(buffer: AnsiBufferLike, y: number): LineAt {
  const lines = new Map<number, WrappedLine>();
  const lineAt: LineAt = (away) => {
    const known = lines.get(away);
    if (known) return known;
    const line = wrappedLine(buffer, rowAway(away));
    lines.set(away, line);
    return line;
  };
  const rowAway = (away: number): number => {
    if (away === 0) return y;
    if (away < 0) return lineAt(away + 1).first - 1;
    const before = lineAt(away - 1);
    return before.first + before.starts.length - 1;
  };
  return lineAt;
}

function rowsOf({ first, starts }: WrappedLine, { line, from, to }: Part): RowPart[] {
  return starts.slice(0, -1).flatMap((start, i) => {
    const begin = Math.max(from, start);
    const end = Math.min(to, starts[i + 1] as number);
    return begin < end ? [{ y: first + i, from: begin - start, text: line.slice(begin, end) }] : [];
  });
}

function placedAt(lineAt: LineAt, { address, at }: Place): RowPart[] | null {
  for (let i = at + 1; i < address.length; i++) {
    if (lineAt(i - at).text !== address[i]?.line) return null;
  }
  for (let i = at - 1; i >= 0; i--) {
    if (lineAt(i - at).text !== address[i]?.line) return null;
  }
  const rows = address.flatMap((part, i) => rowsOf(lineAt(i - at), part));
  return rows.length <= MAX_CUT_ROWS ? rows : null;
}

export function lengthOf(rows: readonly RowPart[]): number {
  return rows.reduce((length, row) => length + row.text.length, 0);
}

class CutAddressMemory {
  private readonly addresses = new Map<string, Address>();
  private readonly places = new Map<string, Place[]>();
  private seen: MarkerLike | "all" | null = null;

  constructor(private readonly term: TerminalLike) {}

  at(y: number, firstRowsOnly: boolean): RowPart[] | null {
    if (this.places.size === 0) return null;
    const buffer = this.term.buffer.active;
    if (firstRowsOnly && buffer.getLine?.(y)?.isWrapped) return null;
    let best: RowPart[] | null = null;
    const lineAt = linesAround(buffer, y);
    for (const place of this.places.get(lineAt(0).text) ?? []) {
      const rows = placedAt(lineAt, place);
      if (rows && (!best || lengthOf(rows) > lengthOf(best))) best = rows;
    }
    return best;
  }

  learn(): void {
    const from = this.unseenFrom();
    const buffer = this.term.buffer.normal ?? this.term.buffer.active;
    for (let y = from; y < (buffer.length ?? 0); y++) {
      const rows = cutAddressFrom(buffer, y);
      if (!rows) continue;
      this.add(
        rows.map(({ y, from, text }) => ({
          line: wrappedLine(buffer, y).text,
          from,
          to: from + text.length,
        })),
      );
      y = (rows.at(-1) as RowPart).y;
    }
  }

  markSeen(): void {
    const { active } = this.term.buffer;
    this.forgetSeen();
    this.seen =
      active.type === "alternate"
        ? "all"
        : this.term.registerMarker((active.baseY ?? 0) - cursorRow(active));
  }

  forgetSeen(): void {
    if (this.seen !== "all") this.seen?.dispose();
    this.seen = null;
  }

  private unseenFrom(): number {
    const { seen, term } = this;
    if (seen === "all") return Number.POSITIVE_INFINITY;
    if (!seen || seen.line < 0 || !term.markers?.includes(seen)) return 0;
    return Math.max(0, seen.line - MAX_CUT_ROWS);
  }

  private add(address: Address): void {
    const key = address.map(({ line }) => line).join("\n");
    if (this.addresses.has(key)) return;
    this.addresses.set(key, address);
    address.forEach(({ line }, at) => {
      this.places.set(line, [...(this.places.get(line) ?? []), { address, at }]);
    });
    const [oldest] = this.addresses;
    if (oldest && this.addresses.size > MAX_ADDRESSES) this.remove(...oldest);
  }

  private remove(key: string, address: Address): void {
    this.addresses.delete(key);
    for (const { line } of address) {
      const left = this.places.get(line)?.filter((place) => place.address !== address) ?? [];
      if (left.length > 0) this.places.set(line, left);
      else this.places.delete(line);
    }
  }
}

export function rememberedAddressAt(
  term: object,
  y: number,
  firstRowsOnly = false,
): RowPart[] | null {
  return memories.get(term)?.at(y, firstRowsOnly) ?? null;
}

export function keepCutAddresses(term: TerminalLike): Disposable {
  const memory = new CutAddressMemory(term);
  memories.set(term, memory);
  const { resize } = term;
  term.resize = (cols, rows) => {
    if (cols === term.cols) {
      resize.call(term, cols, rows);
      return;
    }
    memory.learn();
    resize.call(term, cols, rows);
    memory.markSeen();
  };
  const switched = term.buffer.onBufferChange?.(() => memory.forgetSeen());
  return {
    dispose() {
      term.resize = resize;
      switched?.dispose();
      memory.forgetSeen();
      memories.delete(term);
    },
  };
}
