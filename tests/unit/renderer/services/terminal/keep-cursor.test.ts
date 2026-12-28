import { expect, spyOn, test } from "bun:test";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import { TopRowKeeper } from "../../../../../src/renderer/services/terminal/keep-top-row";

const XTERM: string = "@xterm/xterm/lib/xterm.mjs";
const { Terminal } = (await import(XTERM)) as { Terminal: typeof XtermTerminal };

const PROMPT = "C:\\work\\a-rather-long-folder\\another-long-folder\\one-more-folder>";

const write = (term: XtermTerminal, text: string) =>
  new Promise<void>((done) => term.write(text, done));

function terminal(reflowCursorLine: boolean): XtermTerminal {
  return new Terminal({ cols: 100, rows: 12, allowProposedApi: true, reflowCursorLine });
}

function resizer(term: XtermTerminal) {
  const keeper = new TopRowKeeper();
  return (cols: number) => keeper.resize(term, () => term.resize(cols, 12));
}

async function resize(term: XtermTerminal, cols: number): Promise<void> {
  resizer(term)(cols);
  await write(term, "");
}

function lastLine(term: XtermTerminal): string {
  const { active } = term.buffer;
  let row = active.baseY + active.cursorY;
  while (row + 1 < active.length && active.getLine(row + 1)?.isWrapped) row++;
  let text = active.getLine(row)?.translateToString(true) ?? "";
  while (active.getLine(row)?.isWrapped)
    text = (active.getLine(--row)?.translateToString(false) ?? "") + text;
  return text;
}

test.each([
  ["a short screen", 2, "dir "],
  ["a full screen", 40, "dir "],
  ["full-width text", 40, "가나다라 마바사 "],
  ["full-width text up to the cursor", 40, "가나다라 마바사"],
])("typing goes on after the prompt whatever the widths on %s", async (_name, lines, typed) => {
  const term = terminal(true);
  await write(term, `${"line\r\n".repeat(lines)}${PROMPT}${typed}`);
  for (const cols of [60, 41, 100, 37, 30, 120]) await resize(term, cols);
  await write(term, "end");
  expect(lastLine(term)).toBe(`${PROMPT}${typed}end`);
  term.dispose();
});

test.each([
  ["letters", 2, PROMPT],
  ["letters on a full screen", 40, PROMPT],
  ["full-width letters", 40, "가나다라마바사아자차카타파하가나다라마바사아자차"],
])("a prompt of %s that fills the row keeps its last letter", async (_name, lines, prompt) => {
  const term = terminal(true);
  await write(term, `${"line\r\n".repeat(lines)}${prompt}`);
  const width = term.buffer.active.cursorX;
  for (const cols of [width, 100, Math.ceil(width / 2), width]) await resize(term, cols);
  await write(term, "end");
  expect(lastLine(term)).toBe(`${prompt}end`);
  await resize(term, 100);
  expect(lastLine(term)).toBe(`${prompt}end`);
  term.dispose();
});

test.each([
  ["a short screen", 2],
  ["a full screen", 40],
])("sizes that come faster than the terminal writes leave the prompt whole on %s", async (_name, lines) => {
  const term = terminal(true);
  await write(term, `${"line\r\n".repeat(lines)}${PROMPT}`);
  const resizeNow = resizer(term);
  for (let cols = 100; cols >= 30; cols -= 5) resizeNow(cols);
  for (let cols = 30; cols <= 90; cols += 3) resizeNow(cols);
  await write(term, "");
  await write(term, "end");
  expect(term.cols).toBe(90);
  expect(lastLine(term)).toBe(`${PROMPT}end`);
  term.dispose();
});

test("the cursor stays on its letter inside the line", async () => {
  const term = terminal(true);
  await write(term, `${PROMPT}abcdef\x1b[3D`);
  for (const cols of [40, 100]) await resize(term, cols);
  await write(term, "X");
  expect(lastLine(term)).toBe(`${PROMPT}abcXef`);
  term.dispose();
});

test("a terminal whose shell redraws its line is left alone", async () => {
  const term = terminal(false);
  await write(term, PROMPT);
  const { cursorX } = term.buffer.active;
  const sent = spyOn(term, "write");
  resizer(term)(80);
  expect(term.buffer.active.cursorX).toBe(cursorX);
  expect(sent).not.toHaveBeenCalled();
  term.dispose();
});
