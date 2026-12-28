import { expect, test } from "bun:test";
import type { ILinkHandler, Terminal as XtermTerminal } from "@xterm/xterm";
import { parseAnsi } from "../../../../../src/renderer/services/terminal/ansi-runs";
import type { TerminalLike } from "../../../../../src/renderer/services/terminal/controller-types";
import {
  createScreenReader,
  readTerminalScreen,
} from "../../../../../src/renderer/services/terminal/screen-reader";
import {
  installWebLinks,
  webLinksOn,
} from "../../../../../src/renderer/services/terminal/web-links";

const XTERM: string = "@xterm/xterm/lib/xterm.mjs";
const { Terminal } = (await import(XTERM)) as { Terminal: typeof XtermTerminal };

function opened({ cols = 80, rows = 12, scrollback = 5000 } = {}) {
  const term = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  const like = term as unknown as TerminalLike;
  const links = installWebLinks(like, { activate: () => {} } as ILinkHandler);
  const { active } = term.buffer;
  return {
    term,
    like,
    links,
    write: (text: string) => new Promise<void>((done) => term.write(text, done)),
    linked: (url: string) => {
      let text = "";
      for (let y = 0; y < active.length; y++) {
        const link = webLinksOn(like, y).find((one) => one.text === url);
        if (!link) continue;
        const { start, end } = link.range;
        const from = start.y === y + 1 ? start.x - 1 : 0;
        const to = end.y === y + 1 ? end.x : term.cols;
        text += active.getLine(y)?.translateToString(true, from, to) ?? "";
      }
      return text;
    },
  };
}

function addressOf(id: number): string {
  return `https://example.com/r/${id}/${"q3-report/".repeat(14)}end?id=${id}`;
}

function cutAt(text: string, cols: number): string {
  return (text.match(new RegExp(`.{1,${cols}}`, "g")) ?? []).join("\r\n");
}

const WIDTHS = [79, 60, 33, 100, 200, 80, 41];

test.each([
  [5000],
  [300],
])("cut addresses stay whole at any width with %d lines kept", async (scrollback) => {
  const { term, write, linked } = opened({ scrollback });
  for (let i = 0; i < 200; i++) await write(`${cutAt(addressOf(i), 80)}\r\nDone ${i}\r\n`);
  for (const cols of WIDTHS) {
    term.resize(cols, 12);
    for (const id of [185, 192, 199]) expect(linked(addressOf(id))).toBe(addressOf(id));
  }
});

test("addresses written between and during changes of the width are kept too", async () => {
  const { term, write, linked } = opened();
  const ids: number[] = [];
  for (const [id, cols] of WIDTHS.entries()) {
    await write(`${cutAt(addressOf(id), term.cols)}\r\nDone\r\n`);
    if (term.cols < addressOf(id).length) ids.push(id);
    term.resize(cols, 12);
    for (const one of ids) expect(linked(addressOf(one))).toBe(addressOf(one));
  }
  expect(ids.length).toBe(6);
});

test("a changed line no longer belongs to the address", async () => {
  const { term, write, linked } = opened();
  const url = addressOf(1);
  await write(cutAt(url, 80));
  term.resize(70, 12);
  expect(linked(url)).toBe(url);
  await write("\r\x1b[2KDone");
  expect(linked(url)).toBe("");
});

test("other computers get the address whole after a change of the width", async () => {
  const { term, like, write } = opened();
  const reader = createScreenReader(() => ({ term: like, cursorHidden: false }));
  const url = addressOf(7);
  await write(`${"line\r\n".repeat(200)}${cutAt(url, 80)}\r\n${"line\r\n".repeat(100)}`);
  for (const cols of WIDTHS) {
    term.resize(cols, 12);
    for (let round = 0; round < 2; round++) {
      await write("more\r\n");
      const { text } = reader.read(2000);
      const runs = text.split("\n").flatMap((line) => parseAnsi(line));
      const joined = runs.filter((run) => run.url === url).map((run) => run.text);
      expect(joined.join("")).toBe(url);
      expect(text).toBe(readTerminalScreen(like, 2000, false).text);
    }
  }
  reader.dispose();
});

test("a full screen program, a cleared record and a reset leave nothing wrong", async () => {
  const { term, write, linked } = opened();
  const url = addressOf(3);
  await write(`${cutAt(url, 80)}\r\n\x1b[?1049h`);
  for (const cols of WIDTHS) term.resize(cols, 12);
  await write(`\x1b[?1049l${cutAt(addressOf(4), 41)}\r\n`);
  term.resize(70, 12);
  for (const id of [3, 4]) expect(linked(addressOf(id))).toBe(addressOf(id));
  await write(`\x1bc${cutAt(addressOf(5), 70)}`);
  term.resize(90, 12);
  expect(linked(url)).toBe("");
  expect(linked(addressOf(5))).toBe(addressOf(5));
});

test("only lines written since the last change of the width are read again", async () => {
  const { term, like, links, write } = opened();
  await write("line\r\n".repeat(4000));
  const { normal } = term.buffer;
  const getLine = normal.getLine.bind(normal);
  let read = 0;
  Object.assign(normal, {
    getLine: (y: number) => {
      read++;
      return getLine(y);
    },
  });
  const readsFor = (cols: number) => {
    read = 0;
    like.resize(cols, 12);
    return read;
  };
  expect(readsFor(79)).toBeGreaterThan(4000);
  expect(readsFor(78)).toBeLessThan(100);
  await write("line\r\n".repeat(50));
  expect(readsFor(77)).toBeLessThan(160);
  links.dispose();
  expect(readsFor(76)).toBe(0);
});
