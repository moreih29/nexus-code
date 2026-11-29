import { consoleSink, type LogSink, loggerOver } from "./sink";
import type { Logger, LogSource } from "./types";

function hasWindowMessaging(): boolean {
  return typeof window !== "undefined" && typeof window.addEventListener === "function";
}

function electronLogBridge(): LogSink | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as { __electronLog?: Partial<LogSink> }).__electronLog;
  if (!bridge) return null;
  const { error, warn, info, debug } = bridge;
  if ([error, warn, info, debug].some((fn) => typeof fn !== "function")) return null;
  return bridge as LogSink;
}

export function createLogger(source: LogSource | string): Logger {
  return loggerOver(source, () => {
    const bridge = electronLogBridge();
    if (bridge !== null) return bridge;
    if (!hasWindowMessaging()) return consoleSink;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return (require("electron-log/renderer") as { default: unknown }).default as LogSink;
    } catch {
      return consoleSink;
    }
  });
}
