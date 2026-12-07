import { describe, expect, test } from "bun:test";
import { flattenOnWhite } from "../../../../../src/main/features/remote/image-flatten";

describe("an image shrunk to JPEG", () => {
  test("shows white where it was clear, as the app's own shrinking does", () => {
    const pixels = Uint8Array.from([0, 0, 0, 0, 0, 0, 128, 128, 10, 20, 30, 255]);
    expect(flattenOnWhite(pixels)).toBe(true);
    expect([...pixels]).toEqual([255, 255, 255, 255, 127, 127, 255, 255, 10, 20, 30, 255]);
  });

  test("is left as it is when it has nothing clear", () => {
    const pixels = Uint8Array.from([1, 2, 3, 255, 4, 5, 6, 255]);
    expect(flattenOnWhite(pixels)).toBe(false);
    expect([...pixels]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
  });
});
