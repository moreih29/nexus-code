import { describe, expect, mock, test } from "bun:test";
import {
  findInPage,
  nextZoomPercent,
  zoomDirectionOf,
  zoomPage,
} from "../../../../../src/main/features/browser/page-tools";
import { COMMANDS } from "../../../../../src/shared/keybindings/commands";

describe("nextZoomPercent", () => {
  test("steps through Chrome's zoom levels", () => {
    expect(nextZoomPercent(100, "in")).toBe(110);
    expect(nextZoomPercent(110, "in")).toBe(125);
    expect(nextZoomPercent(100, "out")).toBe(90);
    expect(nextZoomPercent(90, "out")).toBe(80);
  });

  test("moves to the nearest level from a value between levels", () => {
    expect(nextZoomPercent(120, "in")).toBe(125);
    expect(nextZoomPercent(120, "out")).toBe(110);
  });

  test("stops at the ends", () => {
    expect(nextZoomPercent(500, "in")).toBe(500);
    expect(nextZoomPercent(25, "out")).toBe(25);
  });

  test("resets to 100", () => {
    expect(nextZoomPercent(300, "reset")).toBe(100);
  });
});

describe("zoomPage", () => {
  test("sets the next factor and returns the percent", () => {
    const setZoomFactor = mock((_factor: number) => {});
    const percent = zoomPage({ getZoomFactor: () => 1.1, setZoomFactor }, "in");
    expect(percent).toBe(125);
    expect(setZoomFactor).toHaveBeenCalledWith(1.25);
  });
});

describe("zoomDirectionOf", () => {
  test("maps the zoom commands", () => {
    expect(zoomDirectionOf(COMMANDS.browserZoomIn)).toBe("in");
    expect(zoomDirectionOf(COMMANDS.browserZoomOut)).toBe("out");
    expect(zoomDirectionOf(COMMANDS.browserZoomReset)).toBe("reset");
    expect(zoomDirectionOf(COMMANDS.browserReload)).toBeNull();
  });
});

describe("findInPage", () => {
  function page() {
    return {
      findInPage: mock((_text: string, _options?: unknown) => 1),
      stopFindInPage: mock((_action: string) => {}),
    };
  }

  test("starts a new search for new text", () => {
    const contents = page();
    findInPage(contents, "hello", true, false);
    expect(contents.findInPage).toHaveBeenCalledWith("hello", { forward: true, findNext: true });
  });

  test("moves within the same search", () => {
    const contents = page();
    findInPage(contents, "hello", false, true);
    expect(contents.findInPage).toHaveBeenCalledWith("hello", { forward: false, findNext: false });
  });

  test("clears the search for empty text", () => {
    const contents = page();
    findInPage(contents, "", true, false);
    expect(contents.stopFindInPage).toHaveBeenCalledWith("clearSelection");
    expect(contents.findInPage).not.toHaveBeenCalled();
  });
});
