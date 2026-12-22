import { expect, test } from "bun:test";
import { CLIPBOARD_REFUSED } from "../../../../../src/main/features/browser/clipboard-scripts";
import {
  type ConsoleEntry,
  failureText,
} from "../../../../../src/main/features/cli/browser/console-log";

const entry = (text: string, level: ConsoleEntry["level"] = "error"): ConsoleEntry => ({
  at: 1,
  level,
  text,
});

test("only what the page logged after the action is told", () => {
  const old = entry("Uncaught Error: old");
  expect(failureText([old], old)).toBeNull();
  expect(failureText([old, entry("plain console.error")], old)).toBeNull();
  expect(failureText([old, entry("Uncaught Error: new\n  at x")], old)).toBe(
    "The page logged an error: Uncaught Error: new",
  );
  expect(failureText([entry("Uncaught Error: first")], undefined)).toContain("first");
});

test("a prompt with no answer says how to answer it", () => {
  const text = failureText([entry("Uncaught Error: prompt() is not supported.")], undefined);
  expect(text).toContain("nexus browser dialog prompt TEXT");
});

test("a refused copy is told", () => {
  expect(failureText([entry(CLIPBOARD_REFUSED, "warning")], undefined)).toBe(CLIPBOARD_REFUSED);
});
