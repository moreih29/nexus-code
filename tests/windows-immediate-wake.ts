import { jest } from "bun:test";
import timers from "node:timers";

function wakeOnImmediate(): void {
  const schedule = timers.setImmediate;
  const wake = () => {};
  const setImmediateAndWake = ((callback: (...args: unknown[]) => void, ...args: unknown[]) => {
    if (!jest.isFakeTimers()) setTimeout(wake, 0);
    return schedule(callback, ...args);
  }) as typeof setImmediate;
  timers.setImmediate = setImmediateAndWake;
  globalThis.setImmediate = setImmediateAndWake;
}

if (process.platform === "win32") wakeOnImmediate();
