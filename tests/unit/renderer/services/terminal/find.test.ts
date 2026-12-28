import { expect, test } from "bun:test";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import type { TerminalLike } from "../../../../../src/renderer/services/terminal/controller-types";
import { createTerminalFinder } from "../../../../../src/renderer/services/terminal/find";

const XTERM: string = "@xterm/xterm/lib/xterm.mjs";
const { Terminal } = (await import(XTERM)) as { Terminal: typeof XtermTerminal };

const LONG = `${"padding ".repeat(20)}${"needle ".repeat(6)}`;

async function searched(scrollback: number) {
  const term = new Terminal({ cols: 100, rows: 10, scrollback, allowProposedApi: true });
  const write = (text: string) => new Promise<void>((done) => term.write(text, done));
  await write(Array.from({ length: 10 }, () => `${LONG}\r\n`).join(""));
  let at = "";
  const finder = createTerminalFinder(
    () => term as unknown as TerminalLike,
    (total, current) => {
      at = `${current}/${total}`;
    },
  );
  finder.search("needle", false);
  return { term, write, finder, at: () => at, settled: () => Bun.sleep(300) };
}

test("a new width keeps the match it was on", async () => {
  const { term, finder, at, settled } = await searched(1000);
  for (let i = 0; i < 9; i++) finder.move(-1);
  expect(at()).toBe("51/60");
  for (const cols of [37, 100, 23, 64, 100]) {
    term.resize(cols, 10);
    await settled();
    expect(at()).toBe("51/60");
  }
  finder.clear();
});

test("the next match right after a new width is the one beside it", async () => {
  const { term, finder, at } = await searched(1000);
  finder.move(-1);
  term.resize(31, 10);
  finder.move(-1);
  expect(at()).toBe("58/60");
  finder.clear();
});

test("output that pushes old lines out keeps the match it was on", async () => {
  const { write, finder, at, settled } = await searched(25);
  expect(at()).toBe("60/60");
  await write("other\r\n".repeat(9));
  await settled();
  expect(at()).toBe(`${at().split("/")[1]}/${at().split("/")[1]}`);
  await write(`${LONG}\r\n`);
  await settled();
  const [current, total] = at().split("/").map(Number);
  expect(current).toBe((total ?? 0) - 6);
  finder.clear();
});

test.each([
  ["the whole screen", "\x1b[H\x1b[2J"],
  ["from the top down", "\x1b[H\x1b[J"],
])("a program that clears %s and draws again keeps the match", async (_, clear) => {
  const { term, write, finder, at, settled } = await searched(1000);
  const page = Array.from({ length: 9 }, (_, i) => `row ${i} needle`).join("\r\n");
  await write(`\x1b[?1049h\x1b[H${page}`);
  finder.search("needle", false);
  for (let i = 0; i < 4; i++) finder.move(-1);
  expect(at()).toBe("5/9");
  await write(`${clear}${page}`);
  await settled();
  expect(at()).toBe("5/9");
  finder.clear();
  term.dispose();
});
