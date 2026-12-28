import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import { patchTerminalText } from "../../../../../packages/remote-protocol/src";
import {
  MAX_OLDER_LINES,
  OLDER_AGAIN_MS,
  type OlderBlock,
  OlderLines,
  type OlderPart,
  withLines,
} from "../../../../../src/renderer/services/remote/terminal-older";
import {
  olderTerminalText,
  startTerminalWatch,
  stopTerminalWatch,
  type TerminalChange,
} from "../../../../../src/renderer/services/remote/terminal-watch";
import type { TerminalLike } from "../../../../../src/renderer/services/terminal/controller-types";
import {
  createScreenReader,
  readTerminalScreen,
} from "../../../../../src/renderer/services/terminal/screen-reader";
import type { TerminalController } from "../../../../../src/renderer/services/terminal/types";
import { type IpcResult, ipcErr, ipcOk } from "../../../../../src/shared/ipc/result";

const XTERM: string = "@xterm/xterm/lib/xterm.mjs";
const { Terminal } = (await import(XTERM)) as { Terminal: typeof XtermTerminal };

const WATCH = "watch";
const LINES = 30;

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  stopTerminalWatch(WATCH);
  jest.useRealTimers();
});

async function settled(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function pair(scrollback = 5000) {
  const term = new Terminal({ cols: 60, rows: 10, scrollback, allowProposedApi: true });
  const like = term as unknown as TerminalLike;
  let output: (ended: boolean) => void = () => {};
  const controller = {
    screenReader: () => createScreenReader(() => ({ term: like, cursorHidden: true })),
    readScreen: (lines: number) => readTerminalScreen(like, lines, true),
    onOutput: (listener: typeof output) => {
      output = listener;
      return () => {};
    },
  } as unknown as TerminalController;

  let sent = 0;
  let rev = 0;
  let text = "";
  let blocks: readonly OlderBlock[] = [];
  let asked = 0;
  const waiting: (() => void)[] = [];
  let held = false;
  const answer = (before?: number): IpcResult<OlderPart> => {
    const older = olderTerminalText(WATCH, before);
    return ipcOk({ rev: sent, ...older });
  };
  const older = new OlderLines({
    fetch: async (before) => {
      asked++;
      const result = answer(before);
      if (held) await new Promise<void>((done) => waiting.push(done));
      return result;
    },
    show: (next) => {
      blocks = next;
    },
  });
  const pushed: { rev: number; change: TerminalChange }[] = [];
  const deliver = () => {
    for (const { rev: of, change } of pushed.splice(0)) {
      const before = text;
      text = patchTerminalText(before, change);
      rev = of;
      older.changed({ watchId: WATCH, rev, ...change }, before, text);
    }
  };
  const start = () => {
    text = startTerminalWatch(
      WATCH,
      controller,
      LINES,
      (change) => pushed.push({ rev: ++sent, change }),
      () => {},
      { ansi: true, scrolls: true },
    ).text;
  };
  return {
    term,
    older,
    start,
    deliver,
    write: async (data: string) => {
      const done = new Promise<void>((resolve) => term.write(data, resolve));
      jest.advanceTimersByTime(20);
      await done;
      output(false);
    },
    flush: () => jest.advanceTimersByTime(300),
    hold: () => {
      held = true;
    },
    release: async () => {
      held = false;
      for (const go of waiting.splice(0)) go();
      await settled();
    },
    asked: () => asked,
    shown: () => [...blocks.flatMap((block) => block.lines), ...text.split("\n")],
    whole: () => readTerminalScreen(like, Number.POSITIVE_INFINITY, true).text.split("\n"),
    text: () => text,
  };
}

function numbered(from: number, count: number): string {
  return Array.from({ length: count }, (_, i) => `\x1b[3${i % 8}mline ${from + i}\x1b[0m\r\n`).join(
    "",
  );
}

test("the lines above come once wanted and follow what scrolls away", async () => {
  const at = pair();
  await at.write(numbered(0, 1000));
  at.start();
  expect(at.shown().length).toBe(LINES);
  at.older.want(true);
  await settled();
  at.deliver();
  expect(at.shown()).toEqual(at.whole());
  for (let i = 0; i < 40; i++) {
    await at.write(numbered(1000 + i * 9, (i % 9) + 1));
    at.flush();
    at.deliver();
    expect(at.shown()).toEqual(at.whole());
  }
  expect(at.asked()).toBe(1);
  at.older.want(false);
  expect(at.shown().length).toBe(LINES);
});

test("lines that scroll away while the older ones are on their way are neither lost nor doubled", async () => {
  const at = pair();
  await at.write(numbered(0, 500));
  at.start();
  await at.write(numbered(500, 7));
  at.hold();
  at.older.want(true);
  await settled();
  await at.write(numbered(600, 12));
  at.flush();
  at.deliver();
  await at.release();
  expect(at.shown()).toEqual(at.whole());

  at.older.want(false);
  jest.advanceTimersByTime(OLDER_AGAIN_MS);
  await at.write(numbered(700, 5));
  at.older.want(true);
  await settled();
  expect(at.shown().length).toBe(LINES);
  at.deliver();
  expect(at.shown()).toEqual(at.whole());
});

test("a screen that shrinks takes its lines back from the older ones", async () => {
  const at = pair();
  await at.write(numbered(0, 300));
  at.start();
  at.older.want(true);
  await settled();
  at.deliver();
  await at.write("\x1b[5A\x1b[J");
  at.flush();
  at.deliver();
  expect(at.shown()).toEqual(at.whole());
  await at.write(numbered(900, 20));
  at.flush();
  at.deliver();
  expect(at.shown()).toEqual(at.whole());
});

test("a cleared record and a full screen program leave no old lines, which come again after", async () => {
  const at = pair();
  await at.write(numbered(0, 300));
  at.start();
  at.older.want(true);
  await settled();
  at.deliver();
  await at.write("\x1b[?1049h\x1b[Hfull screen");
  at.flush();
  at.deliver();
  expect(at.shown()).toEqual(["full screen"]);
  jest.advanceTimersByTime(OLDER_AGAIN_MS);
  await settled();
  at.deliver();
  await at.write("\x1b[?1049l");
  at.flush();
  at.deliver();
  jest.advanceTimersByTime(OLDER_AGAIN_MS);
  await settled();
  at.deliver();
  expect(at.shown()).toEqual(at.whole());
  expect(at.asked()).toBeLessThanOrEqual(3);
});

test("a record too long for one answer comes in parts", async () => {
  const at = pair(9000);
  await at.write(`${`${"\x1b[31mwi\x1b[0mde ".repeat(23)}\r\n`.repeat(4400)}${numbered(0, 50)}`);
  at.start();
  at.older.want(true);
  for (let i = 0; i < 5; i++) await settled();
  at.deliver();
  expect(at.asked()).toBeGreaterThan(1);
  expect(at.shown()).toEqual(at.whole());
});

test("a host that does not know older lines is asked once", async () => {
  let asked = 0;
  const older = new OlderLines({
    fetch: async () => {
      asked++;
      return ipcErr("unsupported", "no such method");
    },
    show: () => {
      throw new Error("nothing to show");
    },
  });
  older.want(true);
  await settled();
  older.want(false);
  older.want(true);
  jest.advanceTimersByTime(OLDER_AGAIN_MS * 3);
  await settled();
  expect(asked).toBe(1);
});

test("no more lines are kept than a terminal keeps", () => {
  let blocks: readonly OlderBlock[] = [];
  for (let i = 0; i < 300; i++) {
    blocks = withLines(
      blocks,
      Array.from({ length: 70 }, (_, n) => `${i}-${n}`),
    );
  }
  const lines = blocks.flatMap((block) => block.lines);
  expect(lines.length).toBeLessThanOrEqual(MAX_OLDER_LINES);
  expect(lines.length).toBeGreaterThan(MAX_OLDER_LINES - 300);
  expect(lines.at(-1)).toBe("299-69");
  expect(new Set(blocks.map((block) => block.id)).size).toBe(blocks.length);
});
