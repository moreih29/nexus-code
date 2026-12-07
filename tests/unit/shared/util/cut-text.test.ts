import { describe, expect, test } from "bun:test";
import { cutText, cutTextEnd } from "../../../../src/shared/util/cut-text";

describe("cutting text to a length", () => {
  test("keeps text that already fits", () => {
    expect(cutText("short", 10)).toBe("short");
  });

  test("cuts plain text at the length", () => {
    expect(cutText("abcdef", 3)).toBe("abc");
  });

  test("never leaves half of an emoji at the end", () => {
    const cut = cutText("ab😀cd", 3);
    expect(cut).toBe("ab");
    expect(cut.isWellFormed()).toBe(true);
  });

  test("keeps a whole emoji that ends at the length", () => {
    expect(cutText("ab😀cd", 4)).toBe("ab😀");
  });

  test("gives nothing for a length of zero", () => {
    expect(cutText("abc", 0)).toBe("");
  });
});

describe("keeping the end of text", () => {
  test("keeps the last characters", () => {
    expect(cutTextEnd("abcdef", 2)).toBe("ef");
  });

  test("never starts with half of an emoji", () => {
    const end = cutTextEnd("ab😀cd", 3);
    expect(end).toBe("cd");
    expect(end.isWellFormed()).toBe(true);
  });

  test("keeps text that already fits", () => {
    expect(cutTextEnd("abc", 5)).toBe("abc");
  });
});
