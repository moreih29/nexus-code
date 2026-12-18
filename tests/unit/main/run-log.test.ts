import { describe, expect, mock, test } from "bun:test";
import { beginRun, type MarkerFs, quitLine, startLine } from "../../../src/main/infra/run-log";

function memoryFs(initial?: string) {
  const files = new Map<string, string>();
  if (initial !== undefined) files.set("m", initial);
  const fs: MarkerFs = {
    read: (f) => files.get(f) ?? null,
    write: (f, t) => void files.set(f, t),
    remove: (f) => void files.delete(f),
  };
  return { files, fs };
}

describe("run log", () => {
  test("start line names build, machine and time to ready", () => {
    const line = startLine({
      version: "1.2.3",
      packaged: true,
      platform: "win32",
      osRelease: "10.0.22631",
      arch: "x64",
      locale: "ko",
      electron: "40.0.0",
      readyMs: 812.4,
    });
    expect(line).toBe(
      "NexusCode started: version=1.2.3 packaged=true os=win32 10.0.22631 arch=x64 locale=ko electron=40.0.0 readyMs=812",
    );
  });

  test("a first run writes a marker and no warning", () => {
    const { files, fs } = memoryFs();
    const warn = mock();
    const run = beginRun("m", "1.0.0", { warn }, () => 1000, fs);
    expect(warn).not.toHaveBeenCalled();
    expect(run.cutShortSince).toBeNull();
    expect(files.get("m")).toContain("1000");
  });

  test("a clean quit writes the quit line and removes the marker", () => {
    const { files, fs } = memoryFs();
    let t = 1000;
    const run = beginRun("m", "1.0.0", { warn: mock() }, () => t, fs);
    t = 61_000;
    const info = mock();
    run.quit({ info });
    expect(info).toHaveBeenCalledWith(quitLine(60_000));
    expect(info.mock.calls[0]?.[0]).toBe("NexusCode quit: uptime=60s");
    expect(files.has("m")).toBe(false);
  });

  test("the quit line is written once, and says why for an update restart", () => {
    const { files, fs } = memoryFs();
    const run = beginRun("m", "1.0.0", { warn: mock() }, () => 1000, fs);
    const info = mock();
    run.quit({ info }, "restart to install an update");
    run.quit({ info });
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toBe(
      "NexusCode quit: uptime=0s (restart to install an update)",
    );
    expect(files.has("m")).toBe(false);
  });

  test("a marker left behind is reported once, without the path", () => {
    const { files, fs } = memoryFs(JSON.stringify({ startedAt: 0, version: "0.9.0" }));
    const warn = mock();
    const run = beginRun("m", "1.0.0", { warn }, () => 5, fs);
    expect(run.cutShortSince).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]?.[0]);
    expect(line).toContain("ended without a quit line");
    expect(line).toContain("1970-01-01T00:00:00.000Z");
    expect(line).toContain("version=0.9.0");
    expect(files.get("m")).toContain('"startedAt":5');
  });

  test("an unreadable marker still counts as a cut-short run", () => {
    const { fs } = memoryFs("not json");
    const warn = mock();
    const run = beginRun("m", "1.0.0", { warn }, () => 5, fs);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(run.cutShortSince).toBeNull();
  });

  test("a cut-short run tells when it was last alive, its memory and why it was quitting", () => {
    const { files, fs } = memoryFs();
    let t = 1000;
    const first = beginRun("m", "1.0.0", { warn: mock() }, () => t, fs);
    t = 61_000;
    first.alive({ mainMb: 310.4, appMb: 2100, freeMb: 512, totalMb: 32768 });
    t = 62_000;
    first.because("Windows ended the session (close-app)");
    first.because("received SIGTERM");
    expect(first.ended).toBe(false);
    const warn = mock();
    beginRun(
      "m",
      "1.0.1",
      { warn },
      () => 100_000,
      fs,
      () => 500_000,
    );
    expect(String(warn.mock.calls[0]?.[0])).toBe(
      "The previous run ended without a quit line (started 1970-01-01T00:00:01.000Z, " +
        "version=1.0.0, last seen alive 1970-01-01T00:01:02.000Z after 61s, " +
        "memory then: main 310 MB, app processes 2100 MB, system 512 of 32768 MB free, " +
        "it was quitting: Windows ended the session (close-app))",
    );
    expect(files.get("m")).toContain('"startedAt":100000');
  });

  test("a cut-short run tells when the computer has restarted since", () => {
    const { fs } = memoryFs(JSON.stringify({ startedAt: 1000, version: "1.0.0", aliveAt: 5000 }));
    const warn = mock();
    beginRun(
      "m",
      "1.0.0",
      { warn },
      () => 100_000,
      fs,
      () => 20_000,
    );
    expect(String(warn.mock.calls[0]?.[0])).toContain(", the computer has restarted since)");
  });

  test("the quit line gives the noted reason, and nothing is marked after it", () => {
    const { files, fs } = memoryFs();
    const run = beginRun("m", "1.0.0", { warn: mock() }, () => 1000, fs);
    run.because("received SIGTERM");
    const info = mock();
    run.quit({ info });
    expect(info.mock.calls[0]?.[0]).toBe("NexusCode quit: uptime=0s (received SIGTERM)");
    expect(run.ended).toBe(true);
    run.alive({ mainMb: 1, appMb: 1, freeMb: 1, totalMb: 1 });
    run.because("late");
    expect(files.has("m")).toBe(false);
  });

  test("a cut-short run tells what the workspace agents' process trees held", () => {
    const { fs } = memoryFs();
    const first = beginRun("m", "1.0.0", { warn: mock() }, () => 1000, fs);
    first.alive({
      mainMb: 300,
      appMb: 1200,
      freeMb: 900,
      totalMb: 32000,
      trees: {
        count: 7,
        mb: 9100,
        top: ["chat claude a30623ec 4100 MB", "terminal 402952ec 900 MB"],
      },
    });
    const warn = mock();
    beginRun(
      "m",
      "1.0.0",
      { warn },
      () => 2000,
      fs,
      () => 500_000,
    );
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      "memory then: main 300 MB, app processes 1200 MB, 7 process trees under the workspace agents " +
        "9100 MB (largest: chat claude a30623ec 4100 MB; terminal 402952ec 900 MB), " +
        "system 900 of 32000 MB free",
    );
  });
});
