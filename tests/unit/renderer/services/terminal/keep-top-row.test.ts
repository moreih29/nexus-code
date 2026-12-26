import { expect, test } from "bun:test";
import { resizeRowsKeepingTop } from "../../../../../src/renderer/services/terminal/keep-top-row";

function terminal(viewportY: number, growsBack: boolean, full = false) {
  const active = {
    type: "normal" as const,
    baseY: 170,
    viewportY,
    length: 200,
    getLine: () => undefined,
  };
  let drawnTop = viewportY;
  let trimmed = 0;
  const term = {
    cols: 80,
    rows: 30,
    buffer: { active },
    resize(_cols: number, rows: number) {
      const by = term.rows - rows;
      term.rows = rows;
      if (by < 0 && !growsBack) return;
      active.baseY += by;
      active.viewportY += by;
      if (!full || by < 0) return;
      trimmed += by;
      active.baseY -= by;
      active.viewportY -= by;
    },
    scrollLines(amount: number) {
      drawnTop = Math.min(active.baseY, drawnTop + amount);
      active.viewportY = drawnTop;
    },
    registerMarker(offset = 0) {
      const row = active.baseY + offset + trimmed;
      return {
        get line() {
          return row - trimmed;
        },
        dispose() {},
      };
    },
    topRow: () => active.viewportY + trimmed,
  };
  return term;
}

test.each([
  ["Windows", false],
  ["others", true],
])("the row being read stays on top as a terminal gets shorter and taller on %s", (_os, growsBack) => {
  const term = terminal(70, growsBack);
  for (const rows of [12, 30, 40, 30]) {
    resizeRowsKeepingTop(term, rows);
    expect(term.rows).toBe(rows);
    expect(term.buffer.active.viewportY).toBe(70);
  }
});

test.each([
  ["Windows", false],
  ["others", true],
])("the row being read stays on top as a full scrollback drops rows on %s", (_os, growsBack) => {
  const term = terminal(70, growsBack, true);
  for (const rows of [12, 30, 12, 30]) {
    resizeRowsKeepingTop(term, rows);
    expect(term.rows).toBe(rows);
    expect(term.topRow()).toBe(70);
  }
});

test("a terminal at its end is left to follow new output", () => {
  const term = terminal(170, true);
  resizeRowsKeepingTop(term, 12);
  expect(term.rows).toBe(30);
});
