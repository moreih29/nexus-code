import { monitorEventLoopDelay } from "node:perf_hooks";
import { limitLog } from "../../shared/log/limit";
import type { Logger } from "../../shared/log/types";
import { takeBusyNotes } from "./busy-notes";
import { appErrors, type RecordError } from "./recent-errors";

export const LOOP_CHECK_MS = 10_000;
export const LOOP_RESOLUTION_MS = 20;
export const LOOP_P99_WARN_MS = 200;
export const LOOP_MAX_WARN_MS = 1000;
export const LOOP_LINE_INTERVAL_MS = 60_000;

export interface DelaySampler {
  enable(): void;
  disable(): void;
  reset(): void;
  percentile(p: number): number;
  readonly max: number;
}

export interface LoopMonitorDeps {
  sampler?: DelaySampler;
  setInterval?: (run: () => void, ms: number) => unknown;
  clearInterval?: (timer: unknown) => void;
  now?: () => number;
  power?: PowerEvents;
  cpuMs?: () => number;
  takeBusy?: () => string[];
  recordState?: RecordError;
}

export interface PowerEvents {
  on(event: "suspend" | "resume", listener: () => void): unknown;
  removeListener(event: "suspend" | "resume", listener: () => void): unknown;
}

export function startEventLoopMonitor(logger: Logger, deps: LoopMonitorDeps = {}): () => void {
  const sampler: DelaySampler =
    deps.sampler ?? (monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS }) as DelaySampler);
  const now = deps.now ?? Date.now;
  const every =
    deps.setInterval ??
    ((run, ms) => {
      const timer = setInterval(run, ms);
      timer.unref();
      return timer;
    });
  const stop = deps.clearInterval ?? ((timer) => clearInterval(timer as NodeJS.Timeout));
  const cpuMs =
    deps.cpuMs ??
    (() => {
      const { user, system } = process.cpuUsage();
      return (user + system) / 1000;
    });
  const recordState = deps.recordState ?? appErrors.recordState;
  const takeBusy = deps.takeBusy ?? takeBusyNotes;
  const limited = limitLog(logger, { intervalMs: LOOP_LINE_INTERVAL_MS, now });

  let slept = false;
  const markSlept = () => {
    slept = true;
  };
  deps.power?.on("suspend", markSlept);
  deps.power?.on("resume", markSlept);

  sampler.enable();
  let lastCheck = now();
  let lastCpu = cpuMs();
  const timer = every(() => {
    const at = now();
    const late = Math.max(0, at - lastCheck - LOOP_CHECK_MS);
    lastCheck = at;
    const p99 = sampler.percentile(99) / 1e6;
    const max = Math.max(sampler.max / 1e6, late);
    sampler.reset();
    const cpuNow = cpuMs();
    const cpu = Math.round(cpuNow - lastCpu);
    lastCpu = cpuNow;
    const busy = takeBusy();
    if (slept) {
      slept = false;
      return;
    }
    if (p99 > LOOP_P99_WARN_MS || max > LOOP_MAX_WARN_MS) {
      const line =
        `main event loop was slow: p99=${Math.round(p99)}ms max=${Math.round(max)}ms over ${LOOP_CHECK_MS / 1000}s, ` +
        `cpu=${cpu}ms, ${busy.length > 0 ? `held by: ${busy.join(", ")}` : "holder unknown"}`;
      limited.log("warn", "event-loop-lag", line);
      recordState("app", "main_held", undefined, line);
    }
  }, LOOP_CHECK_MS);

  return () => {
    stop(timer);
    sampler.disable();
    deps.power?.removeListener("suspend", markSlept);
    deps.power?.removeListener("resume", markSlept);
  };
}
