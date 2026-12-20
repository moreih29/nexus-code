import { afterEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DownloadItem, Session, WebContents } from "electron";
import {
  claimDownload,
  downloadsDir,
  freePath,
  noticeDownloads,
  saveIn,
} from "../../../../../src/main/features/browser/downloads";

const dirs: string[] = [];
function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-user-downloads-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeItem(name: string) {
  const item = new EventEmitter() as EventEmitter & {
    savePath: string;
    getFilename: () => string;
    getSavePath: () => string;
    setSavePath: (p: string) => void;
  };
  item.savePath = "";
  item.getFilename = () => name;
  item.getSavePath = () => item.savePath;
  item.setSavePath = (p) => {
    item.savePath = p;
  };
  return item;
}

function setup(folder?: () => string) {
  const dir = makeDir();
  const session = new EventEmitter();
  const told: string[] = [];
  noticeDownloads(
    session as unknown as Session,
    "persist:browser",
    (_from, file) => told.push(file),
    folder ?? (() => dir),
  );
  const start = (item: ReturnType<typeof makeItem>) =>
    session.emit("will-download", {}, item, {} as WebContents);
  return { dir, session, told, start };
}

describe("freePath", () => {
  const inD = (name: string) => path.join("/d", name);

  test("numbers the name before its extension until it is free", () => {
    const taken = new Set([inD("a.pdf"), inD("a (1).pdf")]);
    expect(freePath("/d", "a.pdf", (p) => taken.has(p))).toBe(inD("a (2).pdf"));
    expect(freePath("/d", "b.pdf", (p) => taken.has(p))).toBe(inD("b.pdf"));
  });

  test("keeps a download's name out of other folders", () => {
    expect(freePath("/d", "../../etc/passwd", () => false)).toBe(inD("passwd"));
    expect(freePath("/d", "", () => false)).toBe(inD("download"));
  });
});

describe("saveIn", () => {
  test("holds a path until its download is done, then goes by the file", () => {
    const dir = path.join(makeDir(), "made");
    const first = makeItem("a.zip");
    expect(saveIn(first as unknown as DownloadItem, dir)).toBe(path.join(dir, "a.zip"));
    expect(fs.existsSync(dir)).toBe(true);
    expect(saveIn(makeItem("a.zip") as unknown as DownloadItem, dir)).toBe(
      path.join(dir, "a (1).zip"),
    );
    first.emit("done", {}, "cancelled");
    expect(saveIn(makeItem("a.zip") as unknown as DownloadItem, dir)).toBe(path.join(dir, "a.zip"));
  });
});

describe("noticeDownloads", () => {
  test("leaves a download a nexus command claimed first where the command saved it", () => {
    const { told, session } = setup();
    const item = makeItem("a.md");
    session.prependListener("will-download", (_event, claimedItem) => {
      claimedItem.setSavePath("/tmp/nexus-downloads/a.md");
      claimDownload(claimedItem);
    });
    session.emit("will-download", {}, item, {} as WebContents);
    expect(item.savePath).toBe("/tmp/nexus-downloads/a.md");
    item.emit("done", {}, "completed");
    expect(told).toEqual([]);
  });

  test("does not tell a download a nexus command claimed after it was saved", () => {
    const { told, start } = setup();
    const item = makeItem("a.md");
    start(item);
    item.setSavePath("/tmp/nexus-downloads/a.md");
    claimDownload(item as unknown as DownloadItem);
    item.emit("done", {}, "completed");
    expect(told).toEqual([]);
  });

  test("leaves a download to the save dialog when no folder can be found", () => {
    const { told, start } = setup(() => {
      throw new Error("Failed to get 'downloads' path");
    });
    const item = makeItem("a.md");
    expect(() => start(item)).not.toThrow();
    expect(item.savePath).toBe("");
    item.setSavePath("/tmp/chosen/a.md");
    item.emit("done", {}, "completed");
    expect(told).toEqual(["a.md"]);
  });
});

describe("downloadsDir", () => {
  test("uses the system downloads folder", () => {
    expect(downloadsDir((name) => `/${name}`)).toBe("/downloads");
  });

  test("falls back to Downloads in the home folder when the system has none", () => {
    const home = makeDir();
    const pathOf = (name: "downloads" | "home") => {
      if (name === "downloads") throw new Error("Failed to get 'downloads' path");
      return home;
    };
    expect(downloadsDir(pathOf)).toBe(path.join(home, "Downloads"));
  });
});
