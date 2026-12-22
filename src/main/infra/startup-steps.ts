import type { Logger } from "../../shared/log/types";
import { appErrors, type RecordError } from "./recent-errors";

export const STARTUP_WARN_MS = 5_000;

export interface StartupSteps {
  mark(name: string): void;
  done(name: string): void;
}

export function startupSteps(
  logger: Logger,
  now: () => number = () => performance.now(),
  recordState: RecordError = appErrors.recordState,
): StartupSteps {
  const startedAt = now();
  let last = startedAt;
  const steps: string[] = [];
  const mark = (name: string) => {
    const at = now();
    steps.push(`${name} ${Math.round(at - last)}ms`);
    last = at;
  };
  return {
    mark,
    done(name) {
      mark(name);
      const total = Math.round(last - startedAt);
      const slow = total >= STARTUP_WARN_MS;
      const line = `startup took ${total}ms: ${steps.join(", ")}`;
      logger[slow ? "warn" : "info"](line);
      if (slow) recordState("app", "startup_slow", undefined, line);
    },
  };
}
