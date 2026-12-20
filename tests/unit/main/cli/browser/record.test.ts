import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserRecordings } from "../../../../../src/main/features/browser/recordings";
import { CLI_COMMANDS } from "../../../../../src/main/features/cli/commands";
import type { CliServices } from "../../../../../src/main/features/cli/context";
import { runCli } from "../../../../../src/main/features/cli/registry";
import {
  type FakeRecordingPages,
  fakeRecordingPages,
} from "../../features/browser/recordings-fake";
import { APP, contextFor, type FakeApp, fakeApp, SHELL_TAB } from "../fake-services";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-record-cli-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function appThatRecords(): { app: FakeApp; all: BrowserRecordings; pages: FakeRecordingPages } {
  const app = fakeApp();
  const pages = fakeRecordingPages();
  const all = new BrowserRecordings(() => pages);
  (app.services as { recordings?: CliServices["recordings"] }).recordings = all;
  app.uiAnswers.set("browser.record.stop", async (args: { recordingId: string }) => {
    await all.finish(args.recordingId, 4.2, "stopped", new Uint8Array([1]));
    return {};
  });
  return { app, all, pages };
}

function nexus(app: FakeApp, argv: string[]) {
  return runCli(
    CLI_COMMANDS,
    contextFor(app, argv, { workspaceId: APP, tabId: SHELL_TAB }, { cwd: dir, tempDir: dir }),
  );
}

describe("nexus browser record", () => {
  test("start asks the app to capture the tab into the file it names", async () => {
    const { app } = appThatRecords();
    const started = await nexus(app, [
      "browser",
      "record",
      "start",
      "--out",
      "clip.webm",
      "--json",
    ]);

    expect(started.exitCode).toBe(0);
    expect(JSON.parse(started.stdout)).toMatchObject({
      path: path.join(dir, "clip.webm"),
      audio: true,
      maxSeconds: 120,
    });
    expect(app.uiCalls.at(-1)).toMatchObject({
      op: "browser.record.start",
      args: { audio: true, maxSeconds: 120 },
    });
  });

  test("stop prints the video and its frames", async () => {
    const { app } = appThatRecords();
    await nexus(app, ["browser", "record", "start", "--out", "clip.webm", "--no-audio"]);
    const stopped = await nexus(app, ["browser", "record", "stop"]);

    expect(stopped.stdout).toContain(`Saved ${path.join(dir, "clip.webm")} (4.2s, `);
    expect(stopped.stdout).toContain("no sound");
    expect(stopped.stdout).toContain(`Frames: ${path.join(dir, "clip.frames.png")}`);
  });

  test("without --out the video goes to the temp directory", async () => {
    const { app } = appThatRecords();
    const started = await nexus(app, ["browser", "record", "start", "--json"]);
    expect(JSON.parse(started.stdout).path).toMatch(/nexus-browser-.*\.webm$/);
  });

  test("a recording the app could not start leaves no file and frees the tab", async () => {
    const { app, all } = appThatRecords();
    app.uiAnswers.set("browser.record.start", () => {
      throw new Error("the page could not be captured");
    });
    const started = await nexus(app, ["browser", "record", "start", "--out", "clip.webm"]);

    expect(started.exitCode).not.toBe(0);
    expect(fs.existsSync(path.join(dir, "clip.webm"))).toBe(false);
    expect([...app.tabs[APP]!].some((tab) => all.recording(tab.id) !== null)).toBe(false);
  });

  test("stop says so when nothing is being recorded", async () => {
    const { app } = appThatRecords();
    const stopped = await nexus(app, ["browser", "record", "stop"]);
    expect(stopped.exitCode).toBe(1);
    expect(stopped.stderr).toContain("is not being recorded");
  });

  test("a tab that draws nothing is refused", async () => {
    const { app, pages } = appThatRecords();
    pages.shown = false;
    const started = await nexus(app, ["browser", "record", "start"]);
    expect(started.exitCode).toBe(1);
    expect(started.stderr).toContain("not shown");
  });

  test("--max takes a second to ten minutes", async () => {
    const { app } = appThatRecords();
    expect((await nexus(app, ["browser", "record", "start", "--max", "11m"])).exitCode).not.toBe(0);
    expect((await nexus(app, ["browser", "record", "start", "--max", "0.5s"])).exitCode).not.toBe(
      0,
    );
    const started = await nexus(app, ["browser", "record", "start", "--max", "30s", "--json"]);
    expect(JSON.parse(started.stdout).maxSeconds).toBe(30);
  });
});
