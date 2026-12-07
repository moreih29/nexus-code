import { describe, expect, test } from "bun:test";
import {
  workspaceFilePath,
  workspaceLinkPath,
} from "../../../../../src/renderer/services/notes/workspace-links";

describe("a file dropped into a note", () => {
  test("links a file under a POSIX workspace by its relative path", () => {
    expect(workspaceLinkPath("/work/app/src/a.ts", "/work/app/")).toBe("src/a.ts");
  });

  test("links a file under a Windows workspace by its relative path", () => {
    expect(workspaceLinkPath("C:\\work\\app\\src\\a.ts", "C:\\work\\app")).toBe("src/a.ts");
  });

  test("keeps a file outside the workspace as it is", () => {
    expect(workspaceLinkPath("D:\\other\\b.ts", "C:\\work\\app")).toBe("D:\\other\\b.ts");
  });
});

describe("a workspace link opened from a note", () => {
  test("resolves a relative link under a POSIX workspace", () => {
    expect(workspaceFilePath("/work/app/", "src/a.ts")).toBe("/work/app/src/a.ts");
  });

  test("resolves a relative link under a Windows workspace", () => {
    expect(workspaceFilePath("C:\\work\\app", "src/a.ts")).toBe("C:\\work\\app\\src\\a.ts");
  });

  test("opens an absolute Windows link as it is", () => {
    expect(workspaceFilePath("C:\\work\\app", "D:\\other\\b.ts")).toBe("D:\\other\\b.ts");
  });
});
