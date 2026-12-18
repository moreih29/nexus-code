import { describe, expect, mock, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { DumpFile, DumpFs } from "../../../src/main/infra/crash-dumps";

const reporterStart = mock();
mock.module("electron", () => ({ crashReporter: { start: reporterStart } }));

const { KEPT_DUMPS, noteCrashDumps, realDumpFs, startCrashDumps } = await import(
  "../../../src/main/infra/crash-dumps"
);

function memoryDumps(dumps: DumpFile[]) {
  const removed: string[] = [];
  const dumpFs: DumpFs = {
    list: () => dumps.filter((dump) => !removed.includes(dump.file)),
    remove: (file) => void removed.push(file),
  };
  return { removed, dumpFs };
}

const dump = (name: string, at: number): DumpFile => ({ name, file: `/c/${name}`, at });

describe("crash dumps", () => {
  test("are kept on this computer and never sent", () => {
    startCrashDumps();
    expect(reporterStart).toHaveBeenCalledWith({ uploadToServer: false });
  });

  test("a run cut short names the dumps written since it started", () => {
    const { dumpFs } = memoryDumps([dump("old.dmp", 50), dump("a.dmp", 120), dump("b.dmp", 200)]);
    const warn = mock();
    noteCrashDumps("/c", 100, { warn }, dumpFs);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toBe(
      "The previous run left 2 crash dumps in the app data's Crashpad folder: b.dmp, a.dmp",
    );
  });

  test("a clean run or one with no new dump says nothing", () => {
    const { dumpFs } = memoryDumps([dump("old.dmp", 50)]);
    const warn = mock();
    noteCrashDumps("/c", null, { warn }, dumpFs);
    noteCrashDumps("/c", 100, { warn }, dumpFs);
    expect(warn).not.toHaveBeenCalled();
  });

  test("only the newest dumps are kept", () => {
    const all = Array.from({ length: KEPT_DUMPS + 3 }, (_, i) => dump(`${i}.dmp`, i));
    const { removed, dumpFs } = memoryDumps(all);
    noteCrashDumps("/c", null, { warn: mock() }, dumpFs);
    expect(removed.sort()).toEqual(["/c/0.dmp", "/c/1.dmp", "/c/2.dmp"]);
  });

  test("finds dumps in Crashpad's folders and nothing else", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-crash-"));
    fs.mkdirSync(path.join(dir, "completed"));
    fs.mkdirSync(path.join(dir, "reports"));
    fs.writeFileSync(path.join(dir, "completed", "one.dmp"), "x");
    fs.writeFileSync(path.join(dir, "reports", "two.dmp"), "x");
    fs.writeFileSync(path.join(dir, "settings.dat"), "x");
    const names = realDumpFs.list(dir).map((found) => found.name);
    expect(names.sort()).toEqual(["one.dmp", "two.dmp"]);
    expect(realDumpFs.list(path.join(dir, "missing"))).toEqual([]);
  });
});
