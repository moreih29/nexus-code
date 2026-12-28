import { expect, test } from "bun:test";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import { TopRowKeeper } from "../../../../../src/renderer/services/terminal/keep-top-row";

const XTERM: string = "@xterm/xterm/lib/xterm.mjs";
const { Terminal } = (await import(XTERM)) as { Terminal: typeof XtermTerminal };

const SYSTEMS = [
  ["Windows", { windowsPty: { backend: "conpty", buildNumber: 26100 } }],
  ["others", {}],
] as const;

const SIZES = [
  [80, 14],
  [50, 14],
  [80, 30],
  [120, 40],
  [33, 12],
  [80, 30],
] as const;

async function terminal(system: (typeof SYSTEMS)[number][1], scrollback = 5000) {
  const term = new Terminal({ cols: 80, rows: 30, scrollback, allowProposedApi: true, ...system });
  const rows = Array.from(
    { length: 600 },
    (_, i) => `row ${i} ${i % 3 === 0 ? `${i}-`.repeat(60) : ""}`,
  );
  await new Promise<void>((done) => term.write(rows.join("\r\n"), done));
  return term;
}

function scrollToRow(
  term: XtermTerminal,
  from: number,
  wanted: (line: { readonly isWrapped: boolean; readonly text: string }) => boolean,
): string {
  const { active } = term.buffer;
  for (let row = from; row < active.baseY; row++) {
    const line = active.getLine(row);
    const text = line?.translateToString(true) ?? "";
    if (!line || !wanted({ isWrapped: line.isWrapped, text })) continue;
    term.scrollToLine(row);
    expect(active.viewportY).toBe(row);
    return text;
  }
  throw new Error(`no such row from ${from} to ${active.baseY}`);
}

const isShort = ({ text }: { readonly text: string }) => /^row \d+ ?$/.test(text);

function topText(term: XtermTerminal): string {
  const { active } = term.buffer;
  return active.getLine(active.viewportY)?.translateToString(true) ?? "";
}

test.each(
  SYSTEMS,
)("the text being read stays on top through any size on %s", async (_os, system) => {
  const term = await terminal(system);
  const keeper = new TopRowKeeper();
  const text = scrollToRow(term, 250, isShort);
  for (const [cols, rows] of SIZES) {
    keeper.resize(term, () => term.resize(cols, rows));
    expect([cols, rows, topText(term)]).toEqual([cols, rows, text]);
  }
});

test.each(
  SYSTEMS,
)("a place inside a wrapped line comes back with the width on %s", async (_os, system) => {
  const term = await terminal(system);
  const keeper = new TopRowKeeper();
  const text = scrollToRow(term, 250, ({ isWrapped }) => isWrapped);
  for (let round = 0; round < 3; round++) {
    for (const [cols, rows] of SIZES) keeper.resize(term, () => term.resize(cols, rows));
    expect(topText(term)).toBe(text);
  }
});

test.each(SYSTEMS)("a full scrollback keeps the text being read on %s", async (_os, system) => {
  const term = await terminal(system, 600);
  const keeper = new TopRowKeeper();
  const text = scrollToRow(term, 540, isShort);
  for (const [cols, rows] of [
    [80, 14],
    [49, 14],
    [80, 30],
  ] as const) {
    keeper.resize(term, () => term.resize(cols, rows));
    expect(topText(term)).toBe(text);
  }
});

test("a new place is taken after scrolling between sizes", async () => {
  const term = await terminal({});
  const keeper = new TopRowKeeper();
  term.scrollToLine(200);
  keeper.resize(term, () => term.resize(60, 20));
  const text = scrollToRow(term, term.buffer.active.viewportY + 40, isShort);
  keeper.resize(term, () => term.resize(100, 30));
  expect(topText(term)).toBe(text);
});

test("a terminal at its end follows new output through any size", async () => {
  const term = await terminal({});
  const keeper = new TopRowKeeper();
  for (const [cols, rows] of SIZES) {
    keeper.resize(term, () => term.resize(cols, rows));
    expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY);
  }
});

test("a scrollbar that learns the new length as it draws still ends on the text", async () => {
  const term = await terminal({});
  const text = scrollToRow(term, term.buffer.active.baseY - 60, isShort);
  const drawn = new Set<() => void>();
  let reach = term.buffer.active.baseY;
  const drawing = {
    buffer: term.buffer,
    options: term.options,
    write: (data: string) => term.write(data),
    get cols() {
      return term.cols;
    },
    registerMarker: (offset?: number) => term.registerMarker(offset),
    scrollLines: (amount: number) =>
      term.scrollToLine(Math.min(reach, term.buffer.active.viewportY + amount)),
    onRender: (callback: () => void) => {
      drawn.add(callback);
      return { dispose: () => drawn.delete(callback) };
    },
  };
  const draw = async () => {
    for (const callback of [...drawn]) callback();
    reach = term.buffer.active.baseY;
    await Promise.resolve();
  };
  const keeper = new TopRowKeeper();
  keeper.resize(drawing, () => term.resize(40, 30));
  expect(topText(term)).not.toBe(text);
  keeper.resize(drawing, () => term.resize(35, 30));
  await draw();
  expect(topText(term)).toBe(text);
  keeper.resize(drawing, () => term.resize(80, 30));
  await draw();
  expect(topText(term)).toBe(text);
  expect(drawn.size).toBe(0);
});

test("a place inside a long line of wide characters is found at any width", async () => {
  const wide = (from: number) =>
    Array.from({ length: 700 }, (_, i) => String.fromCharCode(0xac00 + from + i)).join("");
  for (const [from, to] of [
    [81, 33],
    [91, 60],
    [81, 101],
  ] as const) {
    for (const row of [30, 47, 64]) {
      const term = new Terminal({ cols: from, rows: 20, scrollback: 5000, allowProposedApi: true });
      const lines = Array.from({ length: 10 }, (_, i) => wide(i * 700));
      await new Promise<void>((done) => term.write(lines.join("\r\n"), done));
      term.scrollToLine(row);
      const first = topText(term).slice(0, 1);
      new TopRowKeeper().resize(term, () => term.resize(to, 20));
      expect(topText(term)).toContain(first);
    }
  }
});
