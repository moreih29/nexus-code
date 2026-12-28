import { expect, test } from "bun:test";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import type { TerminalLike } from "../../../../../src/renderer/services/terminal/controller-types";
import {
  createScreenReader,
  readTerminalScreen,
} from "../../../../../src/renderer/services/terminal/screen-reader";

const XTERM: string = "@xterm/xterm/lib/xterm.mjs";
const { Terminal } = (await import(XTERM)) as { Terminal: typeof XtermTerminal };

function opened(scrollback: number) {
  const term = new Terminal({ cols: 40, rows: 10, scrollback, allowProposedApi: true });
  const like = term as unknown as TerminalLike;
  const reader = createScreenReader(() => ({ term: like, cursorHidden: false }));
  return {
    term,
    write: (text: string) => new Promise<void>((done) => term.write(text, done)),
    reader,
    whole: (lines: number) => readTerminalScreen(like, lines, false),
  };
}

const URL = "https://example.com/reports/2026/quarterly/page?filter=1&sort=2&token=abc123def456";

function output(seed: number): string {
  let state = seed;
  const next = (below: number) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
  const kinds = [
    () => `line ${next(1000)}\r\n`,
    () => `\x1b[3${next(8)}m색 ${"한글".repeat(next(30))}\x1b[0m\r\n`,
    () => `${URL} end\r\n`,
    () => `cut ${URL.slice(0, 36)}\r\n${URL.slice(36, 76)}\r\n${URL.slice(76)}\r\n`,
    () => "\x1b]8;;https://example.com/pull/12\x1b\\PR\x1b]8;;\x1b\\\r\n",
    () => "\r\n",
    () => `\x1b[${1 + next(9)}A\x1b[Kredrawn ${next(100)}\r\n`,
    () => `\x1b[H\x1b[J${"top\r\n".repeat(next(9))}`,
    () => (next(6) === 0 ? "\x1b[3J" : "x".repeat(next(200))),
    () => (next(4) === 0 ? "\x1b[?1049h\x1b[Hfull screen" : "\x1b[?1049l"),
    () => (next(12) === 0 ? "\x1bc" : "\x1b[2;6r\x1b[6;1H\r\n\r\n\x1b[r"),
  ];
  return Array.from({ length: 1 + next(40) }, () =>
    (kinds[next(kinds.length)] as () => string)(),
  ).join("");
}

test.each([
  [50, 30],
  [150, 1000],
  [400, 60],
  [1000, 200],
])("reads what a whole read gives, with %d lines kept above and %d asked for", async (scrollback, lines) => {
  const { term, write, reader, whole } = opened(scrollback);
  for (let i = 0; i < 120; i++) {
    await write(output(i * 7919 + scrollback));
    if (i % 17 === 16) term.resize(20 + ((i * 7) % 50), 5 + (i % 12));
    expect(reader.read(lines)).toEqual(whole(lines));
  }
  reader.dispose();
});

test("reads again only the lines that can still change", async () => {
  const { term, write, reader } = opened(5000);
  await write("settled\r\n".repeat(3000));
  let read = 0;
  const { active } = term.buffer;
  const getLine = active.getLine.bind(active);
  const counted = Object.assign(Object.create(active), {
    getLine: (y: number) => {
      read++;
      return getLine(y);
    },
  });
  const reads = (from: typeof reader) => {
    read = 0;
    from.read(2000);
    return read;
  };
  const shown = Object.create(term, { buffer: { value: { active: counted } } });
  const counting = createScreenReader(() => ({ term: shown, cursorHidden: false }));
  expect(reads(counting)).toBeGreaterThan(2000);
  await write("one more\r\n");
  expect(reads(counting)).toBeLessThan(500);
  counting.dispose();
  reader.dispose();
});
