import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { NumberSchema } from "../../../../packages/remote-protocol/src/validation";
import { truncate } from "../../../shared/log/limit";
import { createLogger } from "../../../shared/log/main";
import { redactLogSecrets } from "../../../shared/log/redact-secrets";
import type { LogLevel } from "../../../shared/log/types";
import type { SshErrorCode } from "../../../shared/ssh/errors";

import { getMalformedStdoutLogger } from "./pipe-frames";

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_AGENT_LINE_BYTES = 256 * 1024 * 1024;

export class AgentLineTooLongError extends Error {
  constructor() {
    super(`Agent output line exceeded ${MAX_AGENT_LINE_BYTES} bytes`);
  }
}
export const ABANDONED_REQUEST_IDS_MAX = 1024;

const AGENT_LOG_SRC_MARKER = "agent-log";

let agentFacadeLogger: ReturnType<typeof createLogger> | null = null;
export function getAgentLogger(): ReturnType<typeof createLogger> {
  if (agentFacadeLogger === null) {
    agentFacadeLogger = createLogger("agent");
  }
  return agentFacadeLogger;
}

interface AgentLogRecord {
  src: typeof AGENT_LOG_SRC_MARKER;
  level?: string;
  msg?: string;
  correlationId?: string;
}

export function isAgentLogRecord(value: unknown): value is AgentLogRecord {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).src === AGENT_LOG_SRC_MARKER
  );
}

const AGENT_LOG_FIELDS = new Set(["time", "level", "msg", "src", "correlationId"]);
const AGENT_LOG_STRING_MAX = 512;
const AGENT_LOG_ATTR_MAX = 1024;
const AGENT_LOG_DEPTH_MAX = 4;
const AGENT_LOG_SECRET_KEY =
  /token|passw(?:or)?d|passphrase|secret|apikey|authorization|cookie|credential|privatekey|signature/;

function isSecretLogKey(key: string): boolean {
  const name = key.toLowerCase().replace(/[^a-z\d]/g, "");
  return name === "auth" || name === "key" || AGENT_LOG_SECRET_KEY.test(name);
}

function redactAgentLogValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return truncate(value, AGENT_LOG_STRING_MAX);
  if (typeof value !== "object" || value === null) return value;
  if (depth >= AGENT_LOG_DEPTH_MAX) return "[…]";
  if (Array.isArray(value)) return value.map((item) => redactAgentLogValue(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, redactAgentLogAttr(key, item, depth + 1)]),
  );
}

function redactAgentLogAttr(key: string, value: unknown, depth: number): unknown {
  const hidden = typeof value === "string" || (typeof value === "object" && value !== null);
  if (hidden && isSecretLogKey(key)) return "[redacted]";
  return redactAgentLogValue(value, depth);
}

export function agentLogMessage(record: AgentLogRecord): string {
  const msg = record.msg ?? "(no message)";
  const attrs = Object.entries(record)
    .filter(([key]) => !AGENT_LOG_FIELDS.has(key))
    .map(([key, value]) => {
      const shown = JSON.stringify(redactAgentLogAttr(key, value, 0)) ?? "null";
      return `${key}=${truncate(shown, AGENT_LOG_ATTR_MAX)}`;
    });
  return attrs.length === 0 ? msg : `${msg} ${redactLogSecrets(attrs.join(" "))}`;
}

export function slogLevelToFacade(level: string | undefined): LogLevel {
  switch (level?.toUpperCase()) {
    case "DEBUG":
      return "debug";
    case "WARN":
    case "WARNING":
      return "warn";
    case "ERROR":
      return "error";
    default:
      return "info";
  }
}

export const STDOUT_BACKPRESSURE_HWM = 1 * 1024 * 1024;

export const STDOUT_BACKPRESSURE_LWM = 64 * 1024;

export const AGENT_HEARTBEAT_EVENT = "agent.heartbeat";

export const KEEPALIVE_PING_SLOTS = 6;

export const ReadyFrameSchema = z.looseObject({
  type: z.literal("ready"),
  protocolVersion: z.string().optional(),
  methods: z.array(z.string()).optional(),
  heartbeatIntervalMs: NumberSchema.optional(),
  idleWatchdogMs: NumberSchema.optional(),
  agentEpoch: NumberSchema.optional(),
  capabilities: z.array(z.string()).optional(),
});
export const ResponseResultFrameSchema = z.looseObject({
  id: z.string(),
  result: z.unknown().optional(),
});
export const ResponseErrorFrameSchema = z.looseObject({
  id: z.string(),
  error: z.unknown().optional(),
});
export const EventFrameSchema = z.looseObject({
  event: z.string(),
  payload: z.unknown().optional(),
});

export type ParsedFrame =
  | {
      kind: "ready";
      protocolVersion?: string;
      methods?: string[];
      heartbeatIntervalMs?: number;
      idleWatchdogMs?: number;
      agentEpoch?: number;
      capabilities?: string[];
    }
  | { kind: "response"; id: string; result: unknown }
  | { kind: "error-response"; id: string; error: unknown }
  | { kind: "event"; event: string; payload: unknown };

export interface NdjsonCallOptions {
  readonly correlationId?: string;
  readonly timeoutMs?: number;
}

export interface SshError extends Error {
  readonly code: SshErrorCode;
}

export type NdjsonEventCallback = (payload: unknown) => void;
export type StderrClassifier = (line: string) => SshErrorCode | null;

export interface NdjsonPipeDependencies {
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly stdin: Writable;
  readonly classifyStderr: StderrClassifier;
  readonly onTerminalError: (error: SshError, wasReady: boolean) => void;
  readonly requestTimeoutMs?: number;
  readonly readyTimeoutMs?: number;
  readonly expectedProtocolMajor?: string;
  readonly onDegraded?: () => void;
  readonly onDegradedRecovered?: () => void;
}

export interface NdjsonPipe {
  readonly ready: Promise<void>;
  readonly methods?: readonly string[];
  readonly heartbeatIntervalMs?: number;
  readonly agentEpoch?: number;
  call<TResult = unknown>(
    method: string,
    params?: unknown,
    options?: NdjsonCallOptions,
  ): Promise<TResult>;
  fire(method: string, params?: unknown): void;
  on(event: string, callback: NdjsonEventCallback): () => void;
  dispose(): void;
  fail(error: Error): void;
  notifyClose(): { wasReady: boolean; stderrTail: string };
}

export function createSshError(code: SshErrorCode, cause?: unknown): SshError {
  const error = new Error(messageForSshErrorCode(code), { cause }) as SshError;
  error.name = "SshError";
  (error as Error & { code: SshErrorCode }).code = code;
  try {
    const causeMsg =
      cause instanceof Error ? cause.message : cause === undefined ? "" : String(cause);
    const causeSnippet = redactLogSecrets(causeMsg).slice(0, 600);
    const stack = redactLogSecrets(error.stack ?? "")
      .split("\n")
      .slice(1, 6)
      .join(" | ");
    getMalformedStdoutLogger().warn(
      `SshError throw: code=${code} cause=${causeSnippet} stack=${stack}`,
    );
  } catch {}
  return error;
}

export function createDisposedError(): Error {
  const error = new Error("SSH channel disposed");
  error.name = "AbortError";
  return error;
}

export function messageForSshErrorCode(code: SshErrorCode): string {
  switch (code) {
    case "ssh.connect-failed":
      return "SSH connection failed";
    case "ssh.auth-failed":
      return "SSH authentication failed";
    case "ssh.auth-cancelled":
      return "SSH authentication cancelled";
    case "ssh.session-expired":
      return "SSH browse session expired";
    case "ssh.path-not-found":
      return "Remote path not found";
    case "server.spawn-failed":
      return "Agent failed to start";
    case "server.protocol-error":
      return "Agent protocol error";
    case "server.protocol-version-mismatch":
      return "Agent protocol version mismatch";
    case "ssh.unknown":
      return "SSH transport failed";
    case "transport.unknown":
      return "Agent transport failed";
    case "transport.timeout":
      return "Agent request timed out";
  }
}
