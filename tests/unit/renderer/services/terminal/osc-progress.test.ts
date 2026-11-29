import { describe, expect, test } from "bun:test";
import { progressOf } from "../../../../../src/renderer/services/terminal/osc-progress";

describe("a ConEmu OSC 9;4 progress report", () => {
  test("sets a percent, clamped to 100", () => {
    expect(progressOf("4;1;37", null)).toEqual({ state: "normal", percent: 37 });
    expect(progressOf("4;1;250", null)).toEqual({ state: "normal", percent: 100 });
    expect(progressOf("4;1", null)).toEqual({ state: "normal", percent: 0 });
  });

  test("keeps the last percent for error and paused when none is given", () => {
    const at = { state: "normal" as const, percent: 60 };
    expect(progressOf("4;2", at)).toEqual({ state: "error", percent: 60 });
    expect(progressOf("4;4;", at)).toEqual({ state: "paused", percent: 60 });
    expect(progressOf("4;2;80", at)).toEqual({ state: "error", percent: 80 });
    expect(progressOf("4;4", null)).toEqual({ state: "paused", percent: null });
  });

  test("is indeterminate without a percent", () => {
    expect(progressOf("4;3;50", null)).toEqual({ state: "indeterminate", percent: null });
  });

  test("clears with state 0 or none", () => {
    expect(progressOf("4;0;", null)).toBeNull();
    expect(progressOf("4;0", null)).toBeNull();
    expect(progressOf("4", null)).toBeNull();
  });

  test("is not a progress report otherwise", () => {
    expect(progressOf("Build finished", null)).toBeUndefined();
    expect(progressOf("4 tests failed", null)).toBeUndefined();
    expect(progressOf("4;9;10", null)).toBeUndefined();
    expect(progressOf("9;/Users/me", null)).toBeUndefined();
  });
});
