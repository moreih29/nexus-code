import { describe, expect, test } from "bun:test";
import { patchTerminalText } from "../../../../../packages/remote-protocol/src";
import {
  fitScreen,
  fitText,
  screenChange,
  scrolledChange,
  startTerminalWatch,
  textChange,
} from "../../../../../src/renderer/services/remote/terminal-watch";
import type { TerminalController } from "../../../../../src/renderer/services/terminal/types";

describe("a terminal's text as it changes", () => {
  test("sends only the bottom when the bottom is redrawn, all of it when it scrolled", () => {
    expect(textChange("a\nb\nc", "a\nb\nc")).toBeNull();
    expect(textChange("a\nb\n⠋ working", "a\nb\n⠙ working")).toEqual({
      start: 4,
      text: "⠙ working",
    });
    expect(textChange("a\nb", "b\nc")).toEqual({ start: 0, text: "b\nc" });
    expect(textChange("a\nb\nc", "a\nb")).toEqual({ start: 3, text: "" });
  });

  test("the change makes the new text of the old", () => {
    for (const [was, now] of [
      ["$ ls", "$ ls\nREADME.md"],
      ["a😀b", "a😁b"],
      ["long line", "long"],
    ] as const) {
      const change = textChange(was, now);
      expect(change).not.toBeNull();
      expect(patchTerminalText(was, change as NonNullable<typeof change>)).toBe(now);
    }
  });

  test("does not split an emoji's surrogate pair", () => {
    const change = textChange("a😀", "a😁");
    expect(change?.start).toBe(1);
  });

  test("keeps the end of a text too long, from a line's start", () => {
    const text = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join("\n");
    const fit = fitText(text, 2000);
    expect(new TextEncoder().encode(fit).length).toBeLessThanOrEqual(2000);
    expect(fit.endsWith("line 999")).toBe(true);
    expect(fit.startsWith("line ")).toBe(true);
    expect(fitText("short", 2000)).toBe("short");
  });
});

describe("a terminal's cursor as it moves", () => {
  test("goes with each change, and alone, the text kept, when only it moved", () => {
    const was = { text: "$ git sta", caret: { line: 0, column: 9 } };
    expect(screenChange(was, { text: "$ git stat", caret: { line: 0, column: 10 } })).toEqual({
      start: 9,
      text: "t",
      caret: { line: 0, column: 10 },
    });
    const moved = screenChange(was, { text: "$ git sta", caret: { line: 0, column: 8 } });
    expect(moved).toEqual({ start: 9, text: "", caret: { line: 0, column: 8 } });
    expect(patchTerminalText(was.text, moved as NonNullable<typeof moved>)).toBe(was.text);
    expect(screenChange(was, { ...was })).toBeNull();
  });

  test("hidden, a change tells none", () => {
    const was = { text: "> ", caret: { line: 0, column: 2 } };
    expect(screenChange(was, { text: "> " })).toEqual({ start: 2, text: "" });
    expect(screenChange({ text: "> " }, { text: "> " })).toBeNull();
    expect(screenChange({ text: "a" }, { text: "ab" })).toEqual({ start: 1, text: "b" });
  });

  test("goes up with the lines a text too long loses; above them, it is not told", () => {
    const text = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join("\n");
    const fit = fitScreen({ text, caret: { line: 999, column: 3 } }, 2000);
    const kept = fit.text.split("\n").length;
    expect(fit.caret).toEqual({ line: kept - 1, column: 3 });
    expect(fit.text.split("\n")[fit.caret?.line ?? -1]).toBe("line 999");
    expect(fitScreen({ text, caret: { line: 2, column: 0 } }, 2000).caret).toBeUndefined();
    const small = { text: "a\nb", caret: { line: 1, column: 1 } };
    expect(fitScreen(small)).toBe(small);
  });
});

describe("watching a terminal", () => {
  test("a terminal already gone ends the watch at once", () => {
    const controller = {
      readText: () => "$ exit",
      onOutput: (listener: (ended: boolean) => void) => {
        listener(true);
        return () => {};
      },
    } as unknown as TerminalController;
    let gone = 0;
    const screen = startTerminalWatch(
      "w1",
      controller,
      10,
      () => {},
      () => gone++,
    );
    expect(screen).toEqual({ text: "$ exit" });
    expect(gone).toBe(1);
  });
});

describe("a screen that scrolled", () => {
  const lines = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => `line ${from + i}: compiled`).join("\n");

  test("sends only what was added, and how much left the top", () => {
    const was = lines(0, 400);
    const now = lines(3, 403);
    const change = scrolledChange(was, now);
    expect(change?.dropped).toBe(lines(0, 3).length + 1);
    expect(change?.text).toBe(`\n${lines(400, 403)}`);
    expect(patchTerminalText(was, change as NonNullable<typeof change>)).toBe(now);
    expect(screenChange({ text: was }, { text: now })?.text.length).toBeGreaterThan(7_000);
  });

  test("gives the new screen whatever changed", () => {
    const same = "ok\n".repeat(50);
    for (const [was, now] of [
      [same, `${same.slice(9)}done\n`],
      [lines(0, 50), lines(200, 250)],
      [`${lines(0, 50)}\n$ git`, `${lines(2, 50)}\n$ git status`],
      [lines(0, 50), ""],
      ["", lines(0, 5)],
      [lines(0, 50), lines(5, 50)],
    ] as const) {
      const change = scrolledChange(was, now);
      expect(patchTerminalText(was, change as NonNullable<typeof change>)).toBe(now);
    }
  });

  test("is cut by its size on the wire, where an escape takes six bytes", () => {
    const colored = "\u001b[31mx\u001b[0m\n".repeat(60_000);
    expect(JSON.stringify(fitText(colored)).length).toBeLessThanOrEqual(512 * 1024);
  });
});
