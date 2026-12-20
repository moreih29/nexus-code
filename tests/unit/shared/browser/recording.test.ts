import { describe, expect, test } from "bun:test";
import {
  frameLabel,
  framesFileOf,
  RECORD_LABEL_HEIGHT,
  sheetLayout,
  thinFrames,
} from "../../../../src/shared/browser/recording";

describe("browser recording frames", () => {
  test("thinning keeps every other frame, the first one included", () => {
    const frames = [0, 1000, 2000, 3000, 4000].map((atMs) => ({ atMs, picture: atMs }));
    expect(thinFrames(frames).map((frame) => frame.atMs)).toEqual([0, 2000, 4000]);
  });

  test("a frame is labelled with its minute and second", () => {
    expect(frameLabel(0)).toBe("0:00");
    expect(frameLabel(5_900)).toBe("0:05");
    expect(frameLabel(125_000)).toBe("2:05");
  });

  test("the sheet is four frames wide, with a label row under each row of frames", () => {
    const layout = sheetLayout(6, 480, 300);
    expect(layout.width).toBe(4 * 480);
    expect(layout.height).toBe(2 * (300 + RECORD_LABEL_HEIGHT));
    expect(layout.cells[4]).toEqual({ x: 0, y: 300 + RECORD_LABEL_HEIGHT });
  });

  test("a sheet of fewer than four frames is only as wide as they are", () => {
    expect(sheetLayout(2, 480, 300).width).toBe(960);
  });

  test("the frames file sits beside the video", () => {
    expect(framesFileOf("/tmp/clip.webm")).toBe("/tmp/clip.frames.png");
    expect(framesFileOf("/tmp/clip")).toBe("/tmp/clip.frames.png");
  });
});
