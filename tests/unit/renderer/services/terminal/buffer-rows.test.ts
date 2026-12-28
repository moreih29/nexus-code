import { expect, test } from "bun:test";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import { rowAt, rowsText } from "../../../../../src/renderer/services/terminal/buffer-rows";
import { matchFrom } from "../../../../../src/renderer/services/terminal/find";
import { webLinksOn } from "../../../../../src/renderer/services/terminal/web-links";

const XTERM: string = "@xterm/xterm/lib/xterm.mjs";
const { Terminal } = (await import(XTERM)) as { Terminal: typeof XtermTerminal };

async function shown(text: string, cols = 20) {
  const term = new Terminal({ cols, rows: 6, scrollback: 100, allowProposedApi: true });
  await new Promise<void>((done) => term.write(text, done));
  return term.buffer.active;
}

test("rows a long line wrapped into read as one line, a pushed wide letter without its gap", async () => {
  const buffer = await shown("aaaaaaaaaaaaaaaaaaa한글끝\r\nnext");
  const { text, starts } = rowsText(buffer);
  expect(text.startsWith("aaaaaaaaaaaaaaaaaaa한글끝\nnext\n")).toBe(true);
  expect(text.slice(starts[1], starts[2])).toBe("한글끝\n");
  expect(rowAt(starts, 0)).toBe(0);
  expect(rowAt(starts, 19)).toBe(1);
  expect(rowAt(starts, text.indexOf("next"))).toBe(2);
});

test("a wrapped line's own space at its edge stays", async () => {
  const { text } = rowsText(await shown("aaaaaaaaaaaaaaaaaaa bcd"));
  expect(text.startsWith("aaaaaaaaaaaaaaaaaaa bcd\n")).toBe(true);
});

test("the match at or after a place", () => {
  const found = [2, 4, 10, 12, 20, 22];
  expect([0, 3, 4, 11, 12, 21, 22].map((at) => matchFrom(found, at))).toEqual([
    0, 0, 1, 1, 2, 2, 3,
  ]);
});

test("an address over wrapped rows is one link on each of its rows", async () => {
  const url = "https://example.com/a/long/path?q=서울";
  const active = await shown(`한글 ${url} end`);
  const links = [0, 1, 2].map((y) => webLinksOn({ buffer: { active } }, y));
  expect(links[0]).toEqual(links[1] ?? []);
  expect(links[0]).toEqual([{ text: url, range: { start: { x: 6, y: 1 }, end: { x: 4, y: 3 } } }]);
  expect(webLinksOn({ buffer: { active } }, 3)).toEqual([]);
});
