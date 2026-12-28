import { expect, test } from "bun:test";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import { parseAnsi, withCaret } from "../../../../../src/renderer/services/terminal/ansi-runs";
import { bufferAnsi } from "../../../../../src/renderer/services/terminal/buffer-ansi";
import type { TerminalLike } from "../../../../../src/renderer/services/terminal/controller-types";
import { rowUrlsOf, webLinksOn } from "../../../../../src/renderer/services/terminal/web-links";

const XTERM: string = "@xterm/xterm/lib/xterm.mjs";
const { Terminal } = (await import(XTERM)) as { Terminal: typeof XtermTerminal };

async function shown(lines: string[], cols = 30): Promise<TerminalLike> {
  const term = new Terminal({ cols, rows: 12, scrollback: 100, allowProposedApi: true });
  await new Promise<void>((done) => term.write(lines.join("\r\n"), done));
  return term as unknown as TerminalLike;
}

async function urlsOf(lines: string[], cols?: number): Promise<string[][]> {
  const term = await shown(lines, cols);
  return lines.map((_, y) => webLinksOn(term.buffer.active, y).map((link) => link.text));
}

const HEAD = "https://example.com/reports/20";

test("an address a program cut at the edge is one link on each of its rows", async () => {
  const url = `${HEAD}26/quarterly/regional-breakdow/n?page=12`;
  expect(HEAD.length).toBe(30);
  const lines = [HEAD, "26/quarterly/regional-breakdow", "/n?page=12", "Done"];
  expect(await urlsOf(lines)).toEqual([[url], [url], [url], []]);
});

test("indents and the sides of a box stay out of the link", async () => {
  const indented = await shown(["  see https://example.com/abc/", "  def/12 for more"]);
  expect(webLinksOn(indented.buffer.active, 0)).toEqual([
    {
      text: "https://example.com/abc/def/12",
      range: { start: { x: 7, y: 1 }, end: { x: 30, y: 1 } },
    },
  ]);
  expect(webLinksOn(indented.buffer.active, 1)).toEqual([
    {
      text: "https://example.com/abc/def/12",
      range: { start: { x: 3, y: 2 }, end: { x: 8, y: 2 } },
    },
  ]);
  const boxed = ["│ https://example.com/abc/defg │", "│ hi/12?a=1                     │"];
  const url = "https://example.com/abc/defghi/12?a=1";
  expect(await urlsOf(boxed, 40)).toEqual([[url], [url]]);
});

test("lines that only follow an address stay apart", async () => {
  const followers = [
    "Done",
    "finished.",
    "https://example.com/other",
    "./build.sh",
    "~/notes",
    "- item",
    "--flag value",
    "12:03:11 GET /x",
    "2026-12-28 started",
    "끝",
    "",
  ];
  for (const next of followers) {
    expect((await urlsOf([HEAD, next]))[0]).toEqual([HEAD]);
  }
  expect((await urlsOf(["https://example.com/a", "src/main.ts"]))[0]).toEqual([
    "https://example.com/a",
  ]);
});

test("other computers get the hidden and the cut addresses with the text", async () => {
  const term = await shown([
    "\x1b]8;id=1;https://example.com/pull/12\x1b\\\x1b[34mPR\x1b[0m #12\x1b]8;;\x1b\\ open",
    HEAD,
    "26/q?page=2 ok",
    "plain https://example.com/",
  ]);
  const text = bufferAnsi(term.buffer.active, 20, rowUrlsOf(term));
  const seen = text
    .split("\n")
    .map((line) => parseAnsi(line).map((run) => [run.text, run.url ?? null]));
  const cut = `${HEAD}26/q?page=2`;
  expect(seen).toEqual([
    [
      ["PR", "https://example.com/pull/12"],
      [" #12", "https://example.com/pull/12"],
      [" open", null],
    ],
    [[HEAD, cut]],
    [
      ["26/q?page=2", cut],
      [" ok", null],
    ],
    [["plain https://example.com/", null]],
  ]);
});

test("a hidden address stays through the caret and only opens what may open", () => {
  const link = (url: string) => parseAnsi(`\x1b]8;;${url}\x07abc\x1b]8;;\x07d`);
  expect(withCaret(link("https://example.com/"), 1).map((run) => [run.text, run.url])).toEqual([
    ["a", "https://example.com/"],
    ["b", "https://example.com/"],
    ["c", "https://example.com/"],
    ["d", undefined],
  ]);
  expect(link("javascript:alert(1)")[0]?.url).toBeUndefined();
});
