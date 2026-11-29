import type { Logger, LogMeta, LogSource, NxLogMeta } from "./types";

export type LogSink = {
  error: (...a: unknown[]) => void;
  warn: (...a: unknown[]) => void;
  info: (...a: unknown[]) => void;
  debug: (...a: unknown[]) => void;
};

export const consoleSink: LogSink = {
  error: (...a: unknown[]) => console.error(...a),
  warn: (...a: unknown[]) => console.warn(...a),
  info: (...a: unknown[]) => console.info(...a),
  debug: (...a: unknown[]) => console.debug(...a),
};

function buildMeta(source: LogSource | string, meta?: LogMeta): NxLogMeta {
  return {
    __nx_log: true,
    source,
    ...(meta?.correlationId !== undefined ? { correlationId: meta.correlationId } : {}),
  };
}

export function loggerOver(source: LogSource | string, resolve: () => LogSink): Logger {
  let cached: LogSink | null = null;
  const sink = (): LogSink => {
    cached ??= resolve();
    return cached;
  };
  return {
    error(msg: string, meta?: LogMeta): void {
      sink().error(buildMeta(source, meta), msg);
    },
    warn(msg: string, meta?: LogMeta): void {
      sink().warn(buildMeta(source, meta), msg);
    },
    info(msg: string, meta?: LogMeta): void {
      sink().info(buildMeta(source, meta), msg);
    },
    debug(msg: string, meta?: LogMeta): void {
      sink().debug(buildMeta(source, meta), msg);
    },
  };
}

export interface LoggedMessage {
  date: Date;
  level: string;
  data: unknown[];
  variables?: Record<string, string>;
}

export function loggedParts(message: LoggedMessage): {
  source: string;
  correlationId?: string;
  parts: unknown[];
} {
  const [head, ...rest] = message.data;
  if (
    head !== null &&
    typeof head === "object" &&
    (head as Record<string, unknown>).__nx_log === true
  ) {
    const meta = head as NxLogMeta;
    return { source: meta.source, correlationId: meta.correlationId, parts: rest };
  }
  return { source: message.variables?.processType ?? "main", parts: [head, ...rest] };
}
