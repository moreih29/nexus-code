import { afterEach, describe, expect, test } from "bun:test";
import { screenSizeOf } from "../../../../../src/renderer/components/agent-view/remote-terminal-screen";

const realStyle = globalThis.getComputedStyle;

afterEach(() => {
  globalThis.getComputedStyle = realStyle;
});

function pane(width: number, height: number, cell: number) {
  globalThis.getComputedStyle = (() => ({
    paddingLeft: "12px",
    paddingRight: "12px",
    paddingTop: "6px",
    paddingBottom: "6px",
    fontSize: "10px",
  })) as unknown as typeof getComputedStyle;
  const pre = { clientWidth: width, clientHeight: height } as HTMLElement;
  const sample = { getBoundingClientRect: () => ({ width: cell * 100 }) } as HTMLElement;
  return screenSizeOf(pre, sample);
}

describe("the size a remote terminal pane asks for", () => {
  test("whole cells inside its padding", () => {
    expect(pane(1224, 612, 6)).toEqual({ cols: 200, rows: 50 });
    expect(pane(1225, 623, 6)).toEqual({ cols: 200, rows: 50 });
  });

  test("none for a pane not laid out, and never beyond the protocol's bounds", () => {
    expect(pane(0, 0, 6)).toBeNull();
    expect(pane(1224, 612, 0)).toBeNull();
    expect(pane(30, 20, 6)).toEqual({ cols: 2, rows: 1 });
    expect(pane(100_000, 100_000, 6)).toEqual({ cols: 1000, rows: 500 });
  });
});
