import { describe, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RecentErrors } from "../../../src/main/infra/recent-errors";
import { keepRecentErrors } from "../../../src/main/infra/recent-errors-file";
import {
  ALIVE_MS,
  type RunEndDeps,
  watchRunEnd,
  watchSessionEnd,
} from "../../../src/main/infra/run-end";
import { beginRun } from "../../../src/main/infra/run-log";

type Listener = (...args: unknown[]) => void;

function emitter() {
  const listeners = new Map<string, Listener>();
  return {
    on: (event: string, listener: Listener) => void listeners.set(event, listener),
    emit: (event: string, ...args: unknown[]) => listeners.get(event)?.(...args),
    has: (event: string) => listeners.has(event),
  };
}

function setup(platform: NodeJS.Platform = "darwin") {
  const signals = emitter();
  const power = emitter();
  const run = { alive: mock(), because: mock(), ended: false };
  const logger = { info: mock(), warn: mock(), error: mock() };
  const quit = mock();
  const ticks: Array<{ tick: () => void; ms: number }> = [];
  const memory = { mainMb: 1, appMb: 2, freeMb: 3, totalMb: 4 };
  watchRunEnd({
    run,
    logger,
    quit,
    memory: async () => memory,
    platform,
    signals: signals as RunEndDeps["signals"],
    power: power as RunEndDeps["power"],
    setInterval: (tick, ms) => void ticks.push({ tick, ms }),
  });
  return { signals, power, run, logger, quit, ticks, memory };
}

describe("watchRunEnd", () => {
  test("marks the run alive at once and every minute", async () => {
    const { run, ticks, memory } = setup();
    await Promise.resolve();
    expect(run.alive).toHaveBeenCalledTimes(1);
    expect(ticks[0]?.ms).toBe(ALIVE_MS);
    ticks[0]?.tick();
    await Promise.resolve();
    expect(run.alive).toHaveBeenCalledTimes(2);
    expect(run.alive).toHaveBeenLastCalledWith(memory);
  });

  test("a quit signal is logged, noted as the reason, and quits the app", () => {
    const { signals, run, logger, quit } = setup();
    signals.emit("SIGTERM");
    expect(logger.warn).toHaveBeenCalledWith("received SIGTERM; quitting");
    expect(run.because).toHaveBeenCalledWith("received SIGTERM");
    expect(quit).toHaveBeenCalledTimes(1);
  });

  test("Windows gets no signal handlers", () => {
    const { signals } = setup("win32");
    expect(signals.has("SIGTERM")).toBe(false);
    expect(signals.has("exit")).toBe(true);
  });

  test("an exit without a quit line is logged as an error", () => {
    const { signals, run, logger } = setup();
    signals.emit("exit", 7);
    expect(logger.error).toHaveBeenCalledWith(
      "the main process is exiting without a quit line (code=7)",
    );
    logger.error.mockClear();
    run.ended = true;
    signals.emit("exit", 0);
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("sleep, wake and system shutdown are logged", () => {
    const { power, run, logger } = setup();
    power.emit("suspend");
    power.emit("resume");
    expect(logger.info).toHaveBeenCalledWith("the computer is going to sleep");
    expect(logger.info).toHaveBeenCalledWith("the computer woke up");
    power.emit("shutdown");
    expect(logger.warn).toHaveBeenCalledWith("the system is shutting down or restarting");
    expect(run.because).toHaveBeenCalledWith("the system shut down or restarted");
  });
});

describe("watchSessionEnd", () => {
  test("logs why Windows ends the session and ends the run with it as the reason", () => {
    const win = emitter();
    const run = { because: mock(), quit: mock() };
    const logger = { info: mock(), warn: mock() };
    const flush = mock();
    watchSessionEnd(win as Parameters<typeof watchSessionEnd>[0], run, logger, flush);
    win.emit("query-session-end", { reasons: ["close-app"] });
    expect(logger.warn).toHaveBeenCalledWith("Windows asks to end the session (close-app)");
    expect(run.because).not.toHaveBeenCalled();
    expect(run.quit).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
    win.emit("session-end", { reasons: ["shutdown", "critical"] });
    expect(logger.warn).toHaveBeenCalledWith("Windows is ending the session (shutdown+critical)");
    expect(run.because).toHaveBeenCalledWith("Windows ended the session (shutdown+critical)");
    expect(run.quit).toHaveBeenCalledWith(logger);
    expect(flush).toHaveBeenCalledTimes(1);
    win.emit("session-end", {});
    expect(run.because).toHaveBeenLastCalledWith("Windows ended the session (no reason given)");
  });
});

test("a run Windows ended with its session is not taken for a cut-short one at the next start", () => {
  const files = new Map<string, string>();
  const markerFs = {
    read: (f: string) => files.get(f) ?? null,
    write: (f: string, t: string) => void files.set(f, t),
    remove: (f: string) => void files.delete(f),
  };
  const first = beginRun("m", "1.0.0", { warn: mock() }, () => 1000, markerFs);
  const win = emitter();
  const info = mock();
  watchSessionEnd(
    win as Parameters<typeof watchSessionEnd>[0],
    first,
    { info, warn: mock() },
    mock(),
  );
  win.emit("session-end", { reasons: ["shutdown"] });
  expect(String(info.mock.calls[0]?.[0])).toContain("(Windows ended the session (shutdown))");
  const warn = mock();
  const next = beginRun("m", "1.0.0", { warn }, () => 5000, markerFs);
  expect(warn).not.toHaveBeenCalled();
  expect(next.cutShortSince).toBeNull();
});

test("an error recorded just before Windows ends the session is saved before the process goes", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "session-end-")), "recent-errors.json");
  const errors = new RecentErrors(() => 1000);
  const kept = keepRecentErrors(errors, file, "1.0.0", () => {});
  const win = emitter();
  watchSessionEnd(
    win as Parameters<typeof watchSessionEnd>[0],
    { because: mock(), quit: mock() },
    { info: mock(), warn: mock() },
    kept.flush,
  );
  errors.record("agent", "chat_exit:-1");
  expect(existsSync(file)).toBe(false);
  win.emit("session-end", { reasons: ["shutdown"] });
  expect(readFileSync(file, "utf8")).toContain("chat_exit:-1");
});
