import { consoleSink, type LoggedMessage, type LogSink, loggedParts, loggerOver } from "./sink";
import type { Logger, LogSource } from "./types";

export const LOG_FILE_MAX_BYTES = 2 * 1024 * 1024;

function configureFileTransport(
  log: { transports: { file: Record<string, unknown> } },
  logsDir: string,
): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodePath = require("node:path") as typeof import("node:path");

  const fileTransport = log.transports.file as {
    resolvePathFn: unknown;
    level: string;
    format: unknown;
    maxSize: number;
  };

  fileTransport.maxSize = LOG_FILE_MAX_BYTES;
  fileTransport.resolvePathFn = () => nodePath.join(logsDir, "main.log");
  fileTransport.level = "debug";

  fileTransport.format = ({ message }: { message: LoggedMessage }) => {
    const { source, correlationId, parts: msgParts } = loggedParts(message);

    const entry: Record<string, unknown> = {
      ts: message.date.toISOString(),
      level: message.level,
      source,
      msg: msgParts.length === 1 && typeof msgParts[0] === "string" ? msgParts[0] : msgParts,
    };

    if (correlationId !== undefined) {
      entry.correlationId = correlationId;
    }

    return [JSON.stringify(entry)];
  };
}

function configureConsoleTransport(log: {
  transports: { console: Record<string, unknown> };
}): void {
  const consoleTransport = log.transports.console as {
    level: string | false;
    format: unknown;
  };

  consoleTransport.level = "info";

  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", () => {
      consoleTransport.level = false;
    });
  }

  consoleTransport.format = ({ message }: { message: LoggedMessage }) => {
    const { source, correlationId, parts: msgParts } = loggedParts(message);

    const prefix = correlationId ? `[${source}] [${correlationId}]` : `[${source}]`;

    return [
      message.date.toISOString().slice(11, 23),
      message.level.toUpperCase(),
      prefix,
      ...msgParts,
    ];
  };
}

export function initMainLogger(): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { app, session } = require("electron") as typeof import("electron");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const log = (require("electron-log/main") as { default: unknown }).default as {
    transports: { file: Record<string, unknown>; console: Record<string, unknown> };
    initialize(options: {
      getSessions: () => unknown[];
      includeFutureSession: boolean;
      includeFutureSessions: boolean;
    }): void;
  };

  const logsDir = app.getPath("logs");
  configureFileTransport(log, logsDir);
  configureConsoleTransport(log);

  log.initialize({
    getSessions: () => [session.defaultSession],
    includeFutureSession: false,
    includeFutureSessions: false,
  });
}

export function createLogger(source: LogSource | string): Logger {
  return loggerOver(source, () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return (require("electron-log/main") as { default: unknown }).default as LogSink;
    } catch {
      return consoleSink;
    }
  });
}
