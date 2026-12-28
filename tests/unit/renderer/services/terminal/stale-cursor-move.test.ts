import { beforeEach, describe, expect, it } from "bun:test";
import type {
  CsiParamsLike,
  TerminalLike,
} from "../../../../../src/renderer/services/terminal/controller-types";
import { installCursorTracking } from "../../../../../src/renderer/services/terminal/parser-hooks";

describe("a cursor move that answers for an older size", () => {
  const handlers = new Map<string, (params: CsiParamsLike) => boolean>();
  const term = { cols: 80, rows: 30, buffer: { active: { cursorX: 6, cursorY: 11 } } };
  const query = () => handlers.get("n")?.([6]);
  const moveTo = (row: number, column: number) => handlers.get("H")?.([row, column]);

  beforeEach(() => {
    handlers.clear();
    term.cols = 80;
    term.rows = 30;
    const parser = {
      registerCsiHandler: (
        id: { prefix?: string; final: string },
        callback: (params: CsiParamsLike) => boolean,
      ) => {
        if (id.prefix === undefined) handlers.set(id.final, callback);
        return { dispose: () => {} };
      },
      registerEscHandler: () => ({ dispose: () => {} }),
    };
    Object.assign(term, { parser });
    installCursorTracking(term as unknown as TerminalLike, () => {});
  });

  it("is ignored once the terminal has a new size", () => {
    expect(query()).toBe(false);
    term.rows = 20;
    expect(moveTo(12, 7)).toBe(true);
    expect(moveTo(12, 7)).toBe(false);
  });

  it("is followed while the size is the same", () => {
    query();
    expect(moveTo(12, 7)).toBe(false);
  });

  it("is followed when it goes elsewhere", () => {
    query();
    term.cols = 60;
    expect(moveTo(1, 1)).toBe(false);
    expect(moveTo(12, 7)).toBe(false);
  });

  it("does not take other status queries for the cursor's", () => {
    handlers.get("n")?.([5]);
    term.cols = 60;
    expect(moveTo(12, 7)).toBe(false);
  });
});
