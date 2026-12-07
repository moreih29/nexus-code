import { describe, expect, test } from "bun:test";
import { cutText } from "../../../../src/shared/util/cut-text";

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
