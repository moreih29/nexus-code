import { describe, expect, it } from "bun:test";
import { windowsPtyFor } from "../../../../../src/renderer/services/terminal/windows-pty";

const local = { kind: "local", rootPath: "C:\\work\\app" } as const;

describe("windowsPtyFor", () => {
  it("tells xterm a local Windows terminal runs under ConPTY of this build", () => {
    expect(windowsPtyFor({ platform: "win32", windowsBuild: 26100 }, local)).toEqual({
      backend: "conpty",
      buildNumber: 26100,
    });
  });

  it("still names ConPTY when the build is unknown", () => {
    expect(windowsPtyFor({ platform: "win32" }, local)).toEqual({ backend: "conpty" });
  });

  it("leaves terminals whose shell runs elsewhere alone", () => {
    const host = { platform: "win32", windowsBuild: 26100 };
    expect(
      windowsPtyFor(host, { kind: "wsl", distro: "Ubuntu", remotePath: "/home/dev" }),
    ).toBeUndefined();
    expect(windowsPtyFor(host, { kind: "ssh", host: "box", remotePath: "/srv" })).toBeUndefined();
    expect(windowsPtyFor(host, undefined)).toBeUndefined();
    expect(windowsPtyFor({ platform: "darwin" }, local)).toBeUndefined();
  });
});
