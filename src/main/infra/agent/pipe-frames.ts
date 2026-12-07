import { createLogger } from "../../../shared/log/main";
import { redactLogSecrets } from "../../../shared/log/redact-secrets";

import {
  createSshError,
  EventFrameSchema,
  MAX_AGENT_LINE_BYTES,
  type ParsedFrame,
  ReadyFrameSchema,
  ResponseErrorFrameSchema,
  ResponseResultFrameSchema,
} from "./pipe-support";

const MALFORMED_LINE_PREVIEW_CHARS = 256;

let malformedStdoutDiagnosticLogger: ReturnType<typeof createLogger> | null = null;
export function getMalformedStdoutLogger(): ReturnType<typeof createLogger> {
  if (malformedStdoutDiagnosticLogger === null) {
    malformedStdoutDiagnosticLogger = createLogger("agent-pipe");
  }
  return malformedStdoutDiagnosticLogger;
}

export function logMalformedStdoutLine(line: string, ready: boolean, error: unknown): void {
  const preview = malformedLinePreview(line);
  const reason = error instanceof SyntaxError ? error.name : redactLogSecrets(String(error));
  getMalformedStdoutLogger().warn(
    `stdout NDJSON parse failed (ready=${ready}, len=${line.length}, reason=${reason}): ${preview}`,
  );
}

function malformedLinePreview(line: string): string {
  const redacted = redactLogSecrets(line);
  const truncated = redacted.length > MALFORMED_LINE_PREVIEW_CHARS ? "…" : "";
  return escapeControlChars(redacted.slice(0, MALFORMED_LINE_PREVIEW_CHARS)) + truncated;
}

function escapeControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += `\\x${code.toString(16).padStart(2, "0")}`;
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      out += `\\x${code.toString(16).padStart(2, "0")}`;
      continue;
    }
    out += value[i];
  }
  return out;
}

export function parseFrame(line: string): ParsedFrame {
  const parsed: unknown = JSON.parse(line);

  if (isRecord(parsed) && parsed.type === "ready") {
    const ready = ReadyFrameSchema.safeParse(parsed);
    if (ready.success) {
      return {
        kind: "ready",
        protocolVersion: ready.data.protocolVersion,
        methods: ready.data.methods,
        heartbeatIntervalMs: ready.data.heartbeatIntervalMs,
        idleWatchdogMs: ready.data.idleWatchdogMs,
        agentEpoch: ready.data.agentEpoch,
        capabilities: ready.data.capabilities,
      };
    }
  }

  if (!isRecord(parsed)) {
    getMalformedStdoutLogger().warn(
      `parseFrame: parsed value is not a record. line=${malformedLinePreview(line)}`,
    );
    throw createSshError("server.protocol-error");
  }

  const hasResult = hasOwnKey(parsed, "result");
  const hasError = hasOwnKey(parsed, "error");
  const hasEvent = hasOwnKey(parsed, "event");
  if (hasResult && hasError) {
    getMalformedStdoutLogger().warn(
      `parseFrame: frame has both result and error. line=${malformedLinePreview(line)}`,
    );
    throw createSshError("server.protocol-error");
  }

  if (!hasResult && !hasError && !hasEvent && typeof parsed.id === "string") {
    return { kind: "response", id: parsed.id, result: null };
  }

  const response = hasResult ? ResponseResultFrameSchema.safeParse(parsed) : null;
  if (response?.success) {
    return {
      kind: "response",
      id: response.data.id,
      result: response.data.result,
    };
  }

  const errorResponse = hasError ? ResponseErrorFrameSchema.safeParse(parsed) : null;
  if (errorResponse?.success) {
    return {
      kind: "error-response",
      id: errorResponse.data.id,
      error: errorResponse.data.error,
    };
  }

  const event = hasEvent ? EventFrameSchema.safeParse(parsed) : null;
  if (event?.success) {
    return {
      kind: "event",
      event: event.data.event,
      payload: event.data.payload,
    };
  }

  getMalformedStdoutLogger().warn(
    `parseFrame: frame matched no known schema. hasResult=${hasResult} hasError=${hasError} hasEvent=${hasEvent} line=${malformedLinePreview(line)}`,
  );
  throw createSshError("server.protocol-error");
}

export function errorFromServerFrame(value: unknown): Error {
  if (!isRecord(value)) {
    return new Error("Agent request failed");
  }

  const message = typeof value.message === "string" ? value.message : "Agent request failed";
  const error = new Error(message);
  if (typeof value.code === "string") {
    (error as Error & { code: string }).code = value.code;
  }
  if (value.data !== undefined) {
    (error as Error & { data: unknown }).data = value.data;
  }
  return error;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwnKey(value: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(value, key);
}

export function protocolMajorMatches(actual: string | undefined, expectedMajor: string): boolean {
  if (actual === undefined) return true;
  return actual.split(".", 1)[0] === expectedMajor;
}

interface LineSplitterBackpressure {
  hwm: number;
  lwm: number;
  pause(): void;
  resume(): void;
}

export function createLineSplitter(
  onLine: (line: string) => void,
  onLineTooLong: () => void,
  backpressure?: LineSplitterBackpressure,
): {
  push(chunk: Buffer): void;
  flush(): void;
} {
  let pending: Buffer | undefined;
  let pendingBytes = 0;
  let oversized = false;
  let tally = 0;
  let paused = false;

  function dispatchLine(line: string): void {
    if (!backpressure) {
      onLine(line);
      return;
    }
    tally += line.length;
    let listenerError: unknown;
    try {
      onLine(line);
    } catch (err) {
      listenerError = err;
    }
    if (!paused && tally > backpressure.hwm) {
      paused = true;
      tally = 0;
      backpressure.pause();
    } else if (paused && tally <= backpressure.lwm) {
      paused = false;
      tally = 0;
      backpressure.resume();
    }
    if (listenerError !== undefined) {
      throw listenerError;
    }
  }

  function postBurstResumeCheck(): void {
    if (backpressure && paused && tally <= backpressure.lwm) {
      paused = false;
      tally = 0;
      backpressure.resume();
    }
  }

  function fits(bytes: number): boolean {
    if (pendingBytes + bytes <= MAX_AGENT_LINE_BYTES) return true;
    pending = undefined;
    pendingBytes = 0;
    oversized = true;
    onLineTooLong();
    return false;
  }

  function append(tail: Buffer): Buffer {
    const end = pendingBytes + tail.length;
    if (!pending || pending.length < end) {
      const capacity = Math.min(MAX_AGENT_LINE_BYTES, Math.max(end, (pending?.length ?? 64) * 2));
      const grown = Buffer.allocUnsafe(capacity);
      pending?.copy(grown, 0, 0, pendingBytes);
      pending = grown;
    }
    tail.copy(pending, pendingBytes);
    pendingBytes = end;
    return pending.subarray(0, end);
  }

  return {
    push(chunk) {
      if (oversized) return;
      let failure: { error: unknown } | undefined;
      let start = 0;
      let newlineIndex = chunk.indexOf(0x0a);
      while (newlineIndex !== -1) {
        const tail = chunk.subarray(start, newlineIndex);
        if (!fits(tail.length)) break;
        const bytes = pending ? append(tail) : tail;
        pending = undefined;
        pendingBytes = 0;
        start = newlineIndex + 1;
        try {
          dispatchLine(bytes.toString("utf8").replace(/\r$/, ""));
        } catch (error) {
          failure ??= { error };
        }
        newlineIndex = chunk.indexOf(0x0a, start);
      }
      if (!oversized && start < chunk.length && fits(chunk.length - start)) {
        append(chunk.subarray(start));
      }
      if (!oversized) postBurstResumeCheck();
      if (failure) throw failure.error;
    },
    flush() {
      if (!pending) {
        postBurstResumeCheck();
        return;
      }
      const line = pending.toString("utf8", 0, pendingBytes).replace(/\r$/, "");
      pending = undefined;
      pendingBytes = 0;
      dispatchLine(line);
      postBurstResumeCheck();
    },
  };
}
