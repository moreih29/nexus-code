import { afterAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";

const statuses: Record<string, string> = {};
const switches = new Set<string>();
const previous = { ...(await import("electron")) };
mock.module("electron", () => ({
  ...previous,
  app: { commandLine: { hasSwitch: (name: string) => switches.has(name) } },
  shell: { openExternal: async () => {} },
  systemPreferences: { getMediaAccessStatus: (kind: string) => statuses[kind] ?? "granted" },
}));
afterAll(() => {
  mock.module("electron", () => previous);
});

const { deniedMedia, privacyItems, isFolderBlocked, isGuardedFolder, privacySettingsUrl } =
  await import("../../../../../src/main/features/shell/privacy");

const failWith = (code: string) => async () => {
  throw Object.assign(new Error(code), { code });
};

describe("privacySettingsUrl", () => {
  test("each system opens the panes it has", () => {
    expect(privacySettingsUrl("localNetwork", "darwin")).toEndWith("?Privacy_LocalNetwork");
    expect(privacySettingsUrl("camera", "win32")).toBe("ms-settings:privacy-webcam");
    expect(privacySettingsUrl("localNetwork", "win32")).toBeUndefined();
    expect(privacySettingsUrl("camera", "linux")).toBeUndefined();
  });
});

describe("privacyItems", () => {
  test("lists what each system has, with a status where it tells one", () => {
    Object.assign(statuses, {
      microphone: "not-determined",
      camera: "restricted",
      screen: "granted",
    });
    const mac = new Map(privacyItems("darwin").map((item) => [item.kind, item.status]));
    expect(mac.get("microphone")).toBe("not-asked");
    expect(mac.get("camera")).toBe("denied");
    expect(mac.get("screen")).toBe("granted");
    expect(mac.get("localNetwork")).toBeNull();
    expect(privacyItems("win32")).toEqual([
      { kind: "microphone", status: null },
      { kind: "camera", status: "denied" },
      { kind: "location", status: null },
      { kind: "notifications", status: null },
    ]);
    expect(privacyItems("linux")).toEqual([]);
  });
});

describe("isFolderBlocked", () => {
  const blocked = (dir: string, code: string, platform: NodeJS.Platform = "darwin") =>
    isFolderBlocked(dir, failWith(code), platform, "/Users/me");

  test("EPERM in a folder macOS guards is a missing permission", async () => {
    expect(await blocked("/Users/me/Documents/work", "EPERM")).toBe(true);
    expect(await blocked("/Volumes/disk", "EPERM")).toBe(true);
  });

  test("ordinary file permissions, other folders and other systems are not", async () => {
    expect(await blocked("/Users/me/Documents/work", "EACCES")).toBe(false);
    expect(await blocked("/Users/me/Library/Mail", "EPERM")).toBe(false);
    expect(await blocked("/Users/me/Documents/work", "EPERM", "win32")).toBe(false);
    expect(await isFolderBlocked("/Users/me/Desktop", async () => [], "darwin", "/Users/me")).toBe(
      false,
    );
  });

  test("a folder that only starts with the same name is not guarded", () => {
    expect(isGuardedFolder("/Users/me/Documents-old", "/Users/me")).toBe(false);
    expect(isGuardedFolder("/Users/me/Desktop/../src", "/Users/me")).toBe(false);
  });
});

describe.skipIf(process.platform === "linux")("deniedMedia", () => {
  test("names only the asked kinds the system refuses", () => {
    statuses.camera = "denied";
    statuses.microphone = "not-determined";
    expect(deniedMedia(["audio", "video"])).toEqual(["camera"]);
    expect(deniedMedia(["audio"])).toEqual([]);
    switches.add("use-fake-device-for-media-stream");
    expect(deniedMedia(["video"])).toEqual([]);
  });
});

test("every macOS permission text has a Korean one", () => {
  const root = `${import.meta.dir}/../../../../..`;
  const config = Bun.YAML.parse(readFileSync(`${root}/electron-builder.yml`, "utf8")) as {
    mac: { extendInfo: Record<string, string> };
  };
  const korean = readFileSync(`${root}/build/mac/ko.lproj/InfoPlist.strings`, "utf8");
  const keys = [...korean.matchAll(/^"(\w+)" = ".+";$/gm)].map((match) => match[1]);
  expect(keys.sort()).toEqual(Object.keys(config.mac.extendInfo).sort());
});
