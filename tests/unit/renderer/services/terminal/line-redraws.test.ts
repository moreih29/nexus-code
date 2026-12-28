import { expect, test } from "bun:test";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import { followConsoleCursor } from "../../../../../src/renderer/services/terminal/console-cursor";
import type { TerminalLike } from "../../../../../src/renderer/services/terminal/controller-types";
import { TopRowKeeper } from "../../../../../src/renderer/services/terminal/keep-top-row";
import { LineRedraws } from "../../../../../src/renderer/services/terminal/line-redraws";

const XTERM: string = "@xterm/xterm/lib/xterm.mjs";
const { Terminal } = (await import(XTERM)) as { Terminal: typeof XtermTerminal };

const PROMPT = `C:\\${"folder\\".repeat(9)}one>`;
const TYPED = "echo half typed";
const LENGTH = PROMPT.length + TYPED.length;

const at = (row: number, chars: number, cols: number) => `${row};${(chars % cols) + 1}`;

const redraw = (from: string, text: string, to: string) =>
  `\x1b[${from}H\x1b[J\x1b[${from}H${text}\x1b[${to}H`;

const redrawTyped = (row: number, cols: number) =>
  redraw(at(row, PROMPT.length, cols), TYPED, at(row, LENGTH, cols));

async function terminal(lines: number) {
  const term = new Terminal({
    cols: 100,
    rows: 10,
    allowProposedApi: true,
    reflowCursorLine: true,
  });
  followConsoleCursor(term as unknown as TerminalLike);
  const redraws = new LineRedraws();
  const keeper = new TopRowKeeper();
  const write = (text: string) => new Promise<void>((done) => redraws.write(term, text, done));
  const output = Array.from({ length: lines }, (_, i) => `line ${i}\r\n`).join("");
  await write(`${output}${PROMPT}${TYPED}`);
  return {
    term,
    write,
    resize: async (cols: number) => {
      keeper.resize(term, () => term.resize(cols, 10));
      await write("");
    },
  };
}

function lines(term: XtermTerminal): string[] {
  const { active } = term.buffer;
  const found: string[] = [];
  for (let row = 0; row < active.length; row++) {
    const line = active.getLine(row);
    const text = line?.translateToString(false) ?? "";
    if (line?.isWrapped) found[found.length - 1] += text;
    else found.push(text);
  }
  return found.map((text) => text.trimEnd()).filter(Boolean);
}

test("a line drawn again higher up keeps its prompt, and typing goes on in place", async () => {
  const { term, write, resize } = await terminal(30);
  await resize(50);
  await resize(100);
  await write(redrawTyped(9, 100));
  expect(term.buffer.active.cursorY).toBe(8);
  await write(`\x1b[${at(9, LENGTH, 100)}H!`);
  expect(lines(term)).toHaveLength(31);
  expect(lines(term).at(-1)).toBe(`${PROMPT}${TYPED}!`);
});

test("a line drawn again lower down brings scrolled lines back", async () => {
  const { term, write } = await terminal(30);
  await write(redrawTyped(5, 100));
  expect(term.buffer.active.cursorY).toBe(4);
  await write(redrawTyped(8, 100));
  expect(term.buffer.active.cursorY).toBe(7);
  expect(lines(term)).toHaveLength(31);
  expect(lines(term).at(-1)).toBe(`${PROMPT}${TYPED}`);
});

test("a line drawn for an older width changes nothing", async () => {
  const { term, write, resize } = await terminal(30);
  await resize(80);
  const { cursorY } = term.buffer.active;
  await write(redrawTyped(5, 100));
  expect(term.buffer.active.cursorY).toBe(cursorY);
  await write("!");
  expect(lines(term).at(-1)).toBe(`${PROMPT}${TYPED}!`);
});

test("a line drawn with other text is shown", async () => {
  const { term, write } = await terminal(3);
  const from = at(4, PROMPT.length, 100);
  await write(redraw(from, "dir", at(4, PROMPT.length + 3, 100)));
  expect(lines(term).at(-1)).toBe(`${PROMPT}dir`);
});

test("a letter typed before the console knows the new rows lands on its line", async () => {
  const { term, write, resize } = await terminal(30);
  await resize(50);
  await resize(100);
  await write(`\x1b[${at(9, LENGTH, 100)}H!\x1b[${at(9, LENGTH + 1, 100)}H`);
  expect(term.buffer.active.cursorY).toBe(8);
  expect(lines(term)).toHaveLength(31);
  expect(lines(term).at(-1)).toBe(`${PROMPT}${TYPED}!`);
});

test("a cursor position that comes back late does not undo what was typed since", async () => {
  const { term, write } = await terminal(3);
  const typed = (from: number, text: string) =>
    `\x1b[${at(4, from, 100)}H${text}\x1b[${at(4, from + text.length, 100)}H`;
  await write("\x1b[6n");
  await write(typed(LENGTH, "ab"));
  await write(`\x1b[${at(4, LENGTH + 1, 100)}H \x1b[${at(4, LENGTH + 1, 100)}H`);
  await write(`\x1b[${at(4, LENGTH, 100)}H \x1b[${at(4, LENGTH, 100)}H`);
  await write(typed(LENGTH, "c"));
  await write("\r\n");
  await write(`\x1b[${at(4, LENGTH, 100)}H`);
  await write("result");
  expect(lines(term).slice(-2)).toEqual([`${PROMPT}${TYPED}c`, "result"]);
});

test("output that comes while a line is drawn again keeps its order", async () => {
  const { term, write } = await terminal(3);
  const done: number[] = [];
  await Promise.all([
    write(redrawTyped(4, 100)).then(() => done.push(1)),
    write("a").then(() => done.push(2)),
    write("b").then(() => done.push(3)),
  ]);
  expect(done).toEqual([1, 2, 3]);
  expect(lines(term).at(-1)).toBe(`${PROMPT}${TYPED}ab`);
});

test("an answer to a question from before a resize does not count as the new rows", async () => {
  const { term, write, resize } = await terminal(30);
  await resize(50);
  const asked = write("\x1b[6n");
  await resize(100);
  await asked;
  const { cursorX, cursorY } = term.buffer.active;
  await write(`\x1b[${cursorY + 1};${cursorX + 1}H`);
  await write(`\x1b[${at(9, LENGTH, 100)}H!\x1b[${at(9, LENGTH + 1, 100)}H`);
  expect(term.buffer.active.cursorY).toBe(8);
  expect(lines(term).at(-1)).toBe(`${PROMPT}${TYPED}!`);
});

test("a letter the console typed before it heard the new rows lands on its line", async () => {
  const { term, write, resize } = await terminal(30);
  await resize(50);
  await resize(100);
  await write("\x1b[6n");
  await write(`\x1b[${at(9, LENGTH, 100)}H!\x1b[${at(9, LENGTH + 1, 100)}H`);
  expect(term.buffer.active.cursorY).toBe(8);
  expect(lines(term).at(-1)).toBe(`${PROMPT}${TYPED}!`);
});

test("the console hears where the cursor is only once a resize has placed it", async () => {
  const { term, write, resize } = await terminal(3);
  const answers: string[] = [];
  term.onData((data) => answers.push(data));
  const asked = write("\x1b[6n");
  await resize(34);
  await asked;
  await write("");
  const { cursorX, cursorY } = term.buffer.active;
  expect(cursorX).toBe(LENGTH % 34);
  expect(answers).toEqual([`\x1b[${cursorY + 1};${cursorX + 1}R`]);
});

test("a letter that comes while a resize places the cursor lands on its line", async () => {
  const { term, write, resize } = await terminal(30);
  const resizes = [resize(14), resize(20)];
  const typed = write(`\x1b[${at(8, LENGTH, 20)}H!\x1b[${at(8, LENGTH + 1, 20)}H`);
  await Promise.all([...resizes, typed]);
  expect(lines(term)).toHaveLength(31);
  expect(lines(term).at(-1)).toBe(`${PROMPT}${TYPED}!`);
});
