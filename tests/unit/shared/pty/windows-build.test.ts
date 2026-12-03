import { describe, expect, it } from "bun:test";
import { windowsBuildOf } from "../../../../src/shared/pty/windows-build";

describe("windowsBuildOf", () => {
  it("reads the build from a Windows version", () => {
    expect(windowsBuildOf("win32", "10.0.26100")).toBe(26100);
  });

  it("has no build off Windows or for an unreadable version", () => {
    expect(windowsBuildOf("darwin", "15.1.0")).toBeUndefined();
    expect(windowsBuildOf("win32", "")).toBeUndefined();
    expect(windowsBuildOf("win32", "10.0")).toBeUndefined();
  });
});
