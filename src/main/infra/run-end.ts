import type { Logger } from "../../shared/log/types";
import type { MemoryNote, Run } from "./run-log";

export const ALIVE_MS = 60_000;
export const QUIT_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

type PowerEvent = "suspend" | "resume" | "shutdown";

export interface RunEndDeps {
  run: Pick<Run, "alive" | "because" | "ended">;
  logger: Pick<Logger, "info" | "warn" | "error">;
  quit(): void;
  memory(): Promise<MemoryNote>;
  platform: NodeJS.Platform;
  signals: { on(event: string, listener: (...args: never[]) => void): unknown };
  power: { on(event: PowerEvent, listener: () => void): unknown };
  setInterval?: (run: () => void, ms: number) => unknown;
}

export function watchRunEnd(deps: RunEndDeps): void {
  const { run, logger } = deps;
  const note = () => {
    void deps
      .memory()
      .then((memory) => run.alive(memory))
      .catch(() => {});
  };
  note();
  const every =
    deps.setInterval ??
    ((tick, ms) => {
      const timer = setInterval(tick, ms);
      timer.unref();
      return timer;
    });
  every(note, ALIVE_MS);

  if (deps.platform !== "win32") {
    for (const signal of QUIT_SIGNALS) {
      deps.signals.on(signal, () => {
        logger.warn(`received ${signal}; quitting`);
        run.because(`received ${signal}`);
        deps.quit();
      });
    }
  }
  deps.signals.on("exit", (code: number) => {
    if (!run.ended) logger.error(`the main process is exiting without a quit line (code=${code})`);
  });

  deps.power.on("suspend", () => {
    note();
    logger.info("the computer is going to sleep");
  });
  deps.power.on("resume", () => {
    note();
    logger.info("the computer woke up");
  });
  deps.power.on("shutdown", () => {
    logger.warn("the system is shutting down or restarting");
    run.because("the system shut down or restarted");
  });
}

export interface SessionEndWindow {
  on(
    event: "query-session-end" | "session-end",
    listener: (event: { reasons?: readonly string[] }) => void,
  ): unknown;
}

export function watchSessionEnd(
  win: SessionEndWindow,
  run: Pick<Run, "because" | "quit">,
  logger: Pick<Logger, "info" | "warn">,
  flush: () => void,
): void {
  const why = (event: { reasons?: readonly string[] }) =>
    event.reasons?.length ? event.reasons.join("+") : "no reason given";
  win.on("query-session-end", (event) => {
    logger.warn(`Windows asks to end the session (${why(event)})`);
  });
  win.on("session-end", (event) => {
    logger.warn(`Windows is ending the session (${why(event)})`);
    run.because(`Windows ended the session (${why(event)})`);
    run.quit(logger);
    flush();
  });
}
