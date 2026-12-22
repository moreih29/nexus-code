import type { Logger } from "../../shared/log/types";

export const STARTUP_WARN_MS = 5_000;

export interface StartupSteps {
  mark(name: string): void;
  done(name: string): void;
}

export function startupSteps(
  logger: Logger,
  now: () => number = () => performance.now(),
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
      logger[total >= STARTUP_WARN_MS ? "warn" : "info"](
        `startup took ${total}ms: ${steps.join(", ")}`,
      );
    },
  };
}
