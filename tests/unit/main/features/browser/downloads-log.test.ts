import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { DownloadLog } from "../../../../../src/main/features/browser/downloads-log";
import { type BrowserDownload, downloadPercent } from "../../../../../src/shared/browser/downloads";

class FakeItem extends EventEmitter {
  received = 0;
  paused = false;
  cancelled = 0;
  constructor(
    private readonly file: string,
    private readonly total = 100,
  ) {
    super();
  }
  getSavePath = () => this.file;
  getReceivedBytes = () => this.received;
  getTotalBytes = () => this.total;
  isPaused = () => this.paused;
  cancel = () => {
    this.cancelled += 1;
  };
}

function logOf(max?: number) {
  const seen: BrowserDownload[][] = [];
  const log = new DownloadLog((downloads) => seen.push(downloads), max);
  return { log, seen };
}

function add(log: DownloadLog, item: FakeItem, partition = "persist:browser"): void {
  log.add(item as unknown as Parameters<DownloadLog["add"]>[0], partition);
}

describe("DownloadLog", () => {
  test("lists the newest download first with its file name", () => {
    const { log, seen } = logOf();
    add(log, new FakeItem("/tmp/one.zip"));
    add(log, new FakeItem("/tmp/dir/two.pdf"));
    expect(log.list().map((download) => download.file)).toEqual(["two.pdf", "one.zip"]);
    expect(log.list()[0]?.state).toBe("progressing");
    expect(seen).toHaveLength(2);
    expect(log.pathOf(log.list()[0]?.id ?? "")).toBe("/tmp/dir/two.pdf");
    expect(log.pathOf("missing")).toBeNull();
  });

  test("reports the final state at once when a download ends", () => {
    const { log, seen } = logOf();
    const item = new FakeItem("/tmp/one.zip");
    add(log, item);
    item.received = 40;
    item.emit("updated", {}, "progressing");
    expect(seen).toHaveLength(1);
    item.received = 100;
    item.emit("done", {}, "completed");
    expect(seen).toHaveLength(2);
    expect(seen[1]?.[0]).toMatchObject({ received: 100, total: 100, state: "completed" });
  });

  test("shows paused and interrupted downloads as such", () => {
    const { log } = logOf();
    const item = new FakeItem("/tmp/one.zip");
    add(log, item);
    item.paused = true;
    item.emit("updated", {}, "progressing");
    expect(log.list()[0]?.state).toBe("paused");
    item.emit("updated", {}, "interrupted");
    expect(log.list()[0]?.state).toBe("interrupted");
    item.emit("done", {}, "cancelled");
  });

  test("cancels only a download that is still running", () => {
    const { log } = logOf();
    const item = new FakeItem("/tmp/one.zip");
    add(log, item);
    const id = log.list()[0]?.id ?? "";
    log.cancel(id);
    expect(item.cancelled).toBe(1);
    item.emit("done", {}, "cancelled");
    log.cancel(id);
    expect(item.cancelled).toBe(1);
  });

  test("clearing keeps the downloads that are still running", () => {
    const { log } = logOf();
    const done = new FakeItem("/tmp/done.zip");
    add(log, done);
    add(log, new FakeItem("/tmp/running.zip"));
    done.emit("done", {}, "completed");
    log.clear("persist:browser");
    expect(log.list().map((download) => download.file)).toEqual(["running.zip"]);
  });

  test("clearing one profile leaves the other profiles' downloads", () => {
    const { log } = logOf();
    const mine = new FakeItem("/tmp/mine.zip");
    const theirs = new FakeItem("/tmp/theirs.zip");
    add(log, mine);
    add(log, theirs, "persist:profile-work0001");
    mine.emit("done", {}, "completed");
    theirs.emit("done", {}, "completed");
    expect(log.list().map((download) => download.partition)).toEqual([
      "persist:profile-work0001",
      "persist:browser",
    ]);
    log.clear("persist:browser");
    expect(log.list().map((download) => download.file)).toEqual(["theirs.zip"]);
  });

  test("keeps no more than the limit", () => {
    const { log } = logOf(2);
    for (const name of ["a", "b", "c"]) add(log, new FakeItem(`/tmp/${name}`));
    expect(log.list().map((download) => download.file)).toEqual(["c", "b"]);
  });
});

describe("downloadPercent", () => {
  test("is unknown without a total size", () => {
    expect(downloadPercent({ received: 10, total: 0 })).toBeNull();
  });

  test("rounds down and stays within 0 to 100", () => {
    expect(downloadPercent({ received: 999, total: 1000 })).toBe(99);
    expect(downloadPercent({ received: 2000, total: 1000 })).toBe(100);
  });
});
