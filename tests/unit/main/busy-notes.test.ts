import { beforeEach, expect, test } from "bun:test";
import { BUSY_MIN_MS, noteBusy, takeBusyNotes, timed } from "../../../src/main/infra/busy-notes";
import { startupSteps } from "../../../src/main/infra/startup-steps";

beforeEach(() => {
  takeBusyNotes();
});

test("keeps the five longest and forgets them once taken", () => {
  noteBusy("short", BUSY_MIN_MS - 1);
  for (const ms of [300, 900, 400, 800, 500, 700]) noteBusy(() => `job${ms}`, ms);
  expect(takeBusyNotes()).toEqual([
    "job900 900ms",
    "job800 800ms",
    "job700 700ms",
    "job500 500ms",
    "job400 400ms",
  ]);
  expect(takeBusyNotes()).toEqual([]);
});

test("a quick run passes its result and error through and leaves no note", () => {
  expect(timed("quick", () => 3)).toBe(3);
  expect(() =>
    timed("broken", () => {
      throw new Error("no");
    }),
  ).toThrow("no");
  expect(takeBusyNotes()).toEqual([]);
});

test.each([
  [100, "info"],
  [8000, "warn"],
] as const)("the startup line names each step, a keychain of %d ms at %s", (ms, level) => {
  const lines: string[] = [];
  const write = (at: string) => (line: string) => lines.push(`${at} ${line}`);
  let t = 50;
  const reported: string[] = [];
  const steps = startupSteps(
    { error: write("error"), warn: write("warn"), info: write("info"), debug: write("debug") },
    () => t,
    (area, code, _status, message) => void reported.push(`${area} ${code} ${message}`),
  );
  t += 20;
  steps.mark("git");
  t += ms;
  steps.mark("keychain");
  t += 5;
  steps.done("window");
  expect(lines).toEqual([
    `${level} startup took ${ms + 25}ms: git 20ms, keychain ${ms}ms, window 5ms`,
  ]);
  expect(reported).toEqual(
    level === "warn" ? [`app startup_slow ${lines[0]?.slice("warn ".length)}`] : [],
  );
});
