import { expect, test } from "bun:test";
import { incrementFileName } from "../../../../../src/renderer/services/fs-mutations/increment-name";

test("copy names advance beyond the safe integer range", () => {
  expect(incrementFileName("note copy 9007199254740992.md")).toBe("note copy 9007199254740993.md");
  expect(incrementFileName("dir.v1 copy 99999999999999999999", true)).toBe(
    "dir.v1 copy 100000000000000000000",
  );
});

test("copy names retain extensions, dotfiles and folder names", () => {
  expect(incrementFileName("a.tar.gz")).toBe("a.tar copy.gz");
  expect(incrementFileName(".env copy")).toBe(".env copy 2");
  expect(incrementFileName("dir.v1", true)).toBe("dir.v1 copy");
});
