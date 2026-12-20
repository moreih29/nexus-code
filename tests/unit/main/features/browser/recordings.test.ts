import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BrowserRecordings,
  RecordingRefused,
} from "../../../../../src/main/features/browser/recordings";
import { fakeRecordingPages } from "./recordings-fake";

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-recordings-"));
  file = path.join(dir, "clips", "one.webm");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function recordings() {
  const pages = fakeRecordingPages();
  let next = 0;
  return {
    pages,
    all: new BrowserRecordings(
      () => pages,
      () => `rec-${++next}`,
    ),
  };
}

describe("BrowserRecordings", () => {
  test("writes the pieces it is given to the file, in order, and reports the result", async () => {
    const { all, pages } = recordings();
    const id = all.begin("tab", file, true);
    await all.append(id, new Uint8Array([1, 2]));
    await all.append(id, new Uint8Array([3]));

    const result = await all.finish(id, 2.5, "stopped", new Uint8Array([9]));

    expect([...fs.readFileSync(file)]).toEqual([1, 2, 3]);
    expect(result).toEqual({
      file,
      frames: path.join(dir, "clips", "one.frames.png"),
      seconds: 2.5,
      bytes: 3,
      audio: true,
      ended: "stopped",
    });
    expect([...fs.readFileSync(path.join(dir, "clips", "one.frames.png"))]).toEqual([9]);
    expect(pages.held).toEqual(["tab"]);
  });

  test("hands the page to capture once, to the request that follows", () => {
    const { all } = recordings();
    all.begin("tab", file, false);
    expect(all.takeTarget()).toMatchObject({ audio: false });
    expect(all.takeTarget()).toBeNull();
  });

  test("refuses a capture nobody asked for by answering with nothing", () => {
    const { all, pages } = recordings();
    const id = all.begin("tab", file, true);
    all.takeTarget();
    expect(pages.refuseStray()).toEqual([[]]);
    expect(all.recording("tab")).toBe(id);
  });

  test("answers the app window's capture requests with one handler", () => {
    const { all, pages } = recordings();
    all.begin("tab", file, true);
    all.begin("other", path.join(dir, "two.webm"), true);
    expect(pages.handlers).toBe(1);
  });

  test("refuses a tab recorded already, a tab with no page and a tab that draws nothing", () => {
    const { all, pages } = recordings();
    all.begin("tab", file, true);
    expect(() => all.begin("tab", file, true)).toThrow(RecordingRefused);
    expect(() => all.begin("gone", file, true)).toThrow(RecordingRefused);
    pages.shown = false;
    expect(() => all.begin("hidden", file, true)).toThrow("not shown");
  });

  test("a finished recording is reported once, and the tab can be recorded again", async () => {
    const { all } = recordings();
    const id = all.begin("tab", file, true);
    expect(all.recording("tab")).toBe(id);
    await all.finish(id, 1, "time");

    expect(all.recording("tab")).toBeNull();
    expect(all.takeResult("tab")?.ended).toBe("time");
    expect(all.takeResult("tab")).toBeNull();
    expect(await all.finish(id, 1, "stopped")).toBeNull();
    expect(() => all.begin("tab", file, true)).not.toThrow();
  });

  test("a recording that could not start leaves no file", async () => {
    const { all } = recordings();
    const id = all.begin("tab", file, true);
    await all.cancel(id);

    expect(fs.existsSync(file)).toBe(false);
    expect(all.recording("tab")).toBeNull();
    expect(all.takeTarget()).toBeNull();
  });
});
