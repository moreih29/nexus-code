import { expect, mock, test } from "bun:test";
import type { TerminalLike } from "../../../../../src/renderer/services/terminal/controller-types";

const { Terminal } = await import("@xterm/xterm/lib/xterm.mjs");
const { LEAVE_FULL_SCREEN, LEAVE_PROGRAM_MODES } = await import(
  "../../../../../src/renderer/services/terminal/controller-support"
);
const { TERMINAL_SCROLLBACK_LINES, terminalLinkHandler, terminalOptions } = await import(
  "../../../../../src/renderer/services/terminal/terminal-options"
);
const links = terminalLinkHandler(
  () => null,
  () => {},
);
const written = (term: { write(data: string, done: () => void): void }, data: string) =>
  new Promise<void>((resolve) => term.write(data, resolve));

test("a program that ended leaves no modes behind, and its last screen until reopened", async () => {
  const term = new Terminal({ allowProposedApi: true, cols: 40, rows: 5 });
  await written(term, "shell\r\n");
  await written(
    term,
    "\x1b[?1049h\x1b[?1h\x1b=\x1b[?1003;1006h\x1b[?1004h\x1b[?2004h\x1b[?2026hLAST",
  );
  await written(term, LEAVE_PROGRAM_MODES);
  expect(term.modes).toEqual(new Terminal({ allowProposedApi: true }).modes);
  expect(term.buffer.active.type).toBe("alternate");
  expect(term.buffer.active.getLine(1)?.translateToString(true)).toBe("LAST");
  await written(term, LEAVE_FULL_SCREEN);
  expect(term.buffer.active.type).toBe("normal");
  expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("shell");
});

test("a shell that ended keeps its text and cursor where they were", async () => {
  const term = new Terminal({ allowProposedApi: true, cols: 40, rows: 5 });
  await written(term, "a\r\nb\r\nend");
  await written(term, LEAVE_PROGRAM_MODES);
  const { cursorX, cursorY } = term.buffer.active;
  expect([cursorX, cursorY]).toEqual([3, 2]);
});

test("narrowing the window keeps the old output", async () => {
  const term = new Terminal({
    ...terminalOptions("warm-dark" as never, links),
    cols: 100,
    rows: 20,
  });
  const count = 3000;
  await written(
    term,
    Array.from({ length: count }, (_, i) => `${i} ${"x".repeat(90)}\r\n`).join(""),
  );
  term.resize(50, 20);
  term.resize(100, 20);
  expect(count * 2).toBeLessThan(TERMINAL_SCROLLBACK_LINES);
  expect(term.buffer.active.getLine(0)?.translateToString(true)).toStartWith("0 xxx");
});

test("a link shows where it leads, and opens on a click that selects nothing", () => {
  const element = { title: "" } as HTMLElement;
  let selection = "";
  const openLink = mock((_url: string) => {});
  const term: Pick<TerminalLike, "element" | "getSelection"> = {
    element,
    getSelection: () => selection,
  };
  const handler = terminalLinkHandler(() => term, openLink);
  const event = {} as MouseEvent;
  const range = {} as never;
  handler.hover?.(event, "https://example.com/a", range);
  expect(element.title).toBe("https://example.com/a");
  handler.leave?.(event, "https://example.com/a", range);
  expect(element.title).toBe("");
  handler.activate(event, "https://example.com/a", range);
  selection = "LINK";
  handler.activate(event, "https://example.com/a", range);
  expect(openLink.mock.calls).toEqual([["https://example.com/a"]]);
});
