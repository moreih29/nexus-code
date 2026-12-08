import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createLogger } from "../../../../shared/log/main";
import type { NdjsonPipe, SshError, StderrClassifier } from "../pipe-support";
import type { AgentCallOptions } from "./index";

let channelLogger: ReturnType<typeof createLogger> | null = null;

export function getChannelLogger(): ReturnType<typeof createLogger> {
  if (channelLogger === null) {
    channelLogger = createLogger("agent-channel");
  }
  return channelLogger;
}

export const CLOSE_LOG_STDERR_TAIL_CHARS = 300;

export const AGENT_READY_TIMEOUT_MS = 30_000;
export const DISPOSE_KILL_GRACE_MS = 100;
const DEFAULT_MAX_PENDING_RECONNECT_CALLS = 32;
const DEFAULT_RECONNECT_DELAY_MS = 100;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 1_000;
const DEFAULT_RECONNECT_CALL_TIMEOUT_MS = 30_000;
export const MAX_CONSECUTIVE_FATAL_RECONNECT_FAILURES = 3;

export const AGENT_PREEMPTED_EVENT = "agent.preempted";

export interface AgentReconnectOptions {
  readonly maxPendingCalls?: number;
  readonly callTimeoutMs?: number;
  readonly initialDelayMs?: number;
  readonly maxDelayMs?: number;
}

export interface ChannelCloseContext {
  readonly code?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly stderrTail?: string;
}

export interface ReconnectingProcessChannelOptions {
  readonly spawn: () => ChildProcessWithoutNullStreams;
  readonly disposeChild?: (child: ChildProcessWithoutNullStreams) => void;
  readonly classifyStderr: StderrClassifier;
  readonly closeError: (wasReady: boolean, context?: ChannelCloseContext) => Error;
  readonly logLabel?: string;
  readonly requestTimeoutMs?: number;
  readonly expectedProtocolMajor?: string;
  readonly reconnect?: AgentReconnectOptions;
  readonly isFatalReconnectError?: (error: SshError) => boolean;
}

export interface ActiveProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly pipe: NdjsonPipe;
  closed: boolean;
  ready: boolean;
  preempted: boolean;
  reconnectAfterClose?: SshError;
  forceKillTimer: NodeJS.Timeout | null;
}

export interface QueuedCall {
  readonly method: string;
  readonly params: unknown;
  readonly options?: AgentCallOptions;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason?: unknown) => void;
  readonly timer: NodeJS.Timeout;
}

export type ChannelState = "connecting" | "ready" | "reconnecting" | "terminal" | "disposed";

export function normalizeReconnectOptions(
  options: AgentReconnectOptions | undefined,
  requestTimeoutMs: number | undefined,
): Required<AgentReconnectOptions> {
  return {
    maxPendingCalls: options?.maxPendingCalls ?? DEFAULT_MAX_PENDING_RECONNECT_CALLS,
    callTimeoutMs: options?.callTimeoutMs ?? requestTimeoutMs ?? DEFAULT_RECONNECT_CALL_TIMEOUT_MS,
    initialDelayMs: options?.initialDelayMs ?? DEFAULT_RECONNECT_DELAY_MS,
    maxDelayMs: options?.maxDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS,
  };
}

type AgentReconnectErrorCode =
  | "agent.reconnect-in-progress"
  | "agent.reconnect-queue-overflow"
  | "agent.reconnect-timeout"
  | "agent.reconnect-unavailable";

interface AgentReconnectError extends Error {
  readonly code: AgentReconnectErrorCode;
  readonly retryable: true;
}

export function createAgentReconnectError(
  code: AgentReconnectErrorCode,
  cause?: unknown,
): AgentReconnectError {
  const error = new Error(messageForReconnectCode(code), { cause }) as AgentReconnectError;
  error.name = "AgentReconnectError";
  (error as Error & { code: AgentReconnectErrorCode }).code = code;
  (error as Error & { retryable: true }).retryable = true;
  return error;
}

export function createDisposedErrorForChannel(): Error {
  const error = new Error("SSH channel disposed");
  error.name = "AbortError";
  return error;
}

function messageForReconnectCode(code: AgentReconnectErrorCode): string {
  switch (code) {
    case "agent.reconnect-in-progress":
      return "Agent reconnect in progress";
    case "agent.reconnect-queue-overflow":
      return "Agent reconnect queue is full";
    case "agent.reconnect-timeout":
      return "Agent reconnect timed out";
    case "agent.reconnect-unavailable":
      return "Agent reconnect unavailable";
  }
}
