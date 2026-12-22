import type { IncomingMessage } from "node:http";
import type WebSocket from "ws";
import { MAX_FRAME_BYTES, type ServerFrame } from "../../../../packages/remote-protocol/src";
import { createLogger } from "../../../shared/log/main";
import type { SocketRetryAfter } from "./retry-after";

export const log = createLogger("remote-relay");

export const CLOSE_REPLACED = 4000;
export const CLOSE_SIGNED_OUT = 4001;
export const CLOSE_FLOODING = 4002;
export const FLOOD_RETRY_INITIAL_MS = 60_000;
export const FLOOD_RETRY_MAX_MS = 15 * 60_000;

export const REPLACED_RETRY_MS = [5_000, 30_000, 120_000] as const;
export const SIGNED_OUT_RETRY_MS = 5_000;
export const SIGNED_OUT_RETRY_MAX_MS = 5 * 60_000;
export const SETTLED_CONNECTION_MS = 10 * 60_000;

export const QUICK_RETRY_EVERY_MS = 30_000;

export const MAX_DELIVERED_CHARS = MAX_FRAME_BYTES + 1024;

export const RELAY_PING = '{"t":"ping"}';
export const RELAY_PONG = '{"t":"pong"}';

export const HEARTBEAT_EVERY_MS = 25_000;
export const PONG_WAIT_MS = 10_000;
export const WAKE_PONG_WAIT_MS = 2_500;
export const MAX_MISSED_PONGS = 2;
export const SEND_BUFFER_STALL_MS = 8_000;
export const SOCKET_OPEN_TIMEOUT_MS = 15_000;
export const SEND_BUFFER_CHECK_MS = 1_000;
export const RECOVERY_LOG_INTERVAL_MS = 30_000;
export type RelayRecoveryReason =
  | "pong-timeout"
  | "presence-timeout"
  | "send-failed"
  | "send-buffer-stalled"
  | "inbox-stalled"
  | "outbox-stalled"
  | "peer-probes-unanswered";
export type RelayWarning = RelayRecoveryReason | "open-timeout" | `pong-miss-${number}`;
export type RelayStopReason = "user" | "room-changed" | "pairing-ended" | "shutdown";
export type LocalCloseReason =
  | RelayRecoveryReason
  | RelayStopReason
  | "open-timeout"
  | "route-change"
  | "upgrade-refused"
  | "superseded";
export type ConnectReason =
  | RelayRecoveryReason
  | "open-timeout"
  | "start"
  | "route-change"
  | "socket-closed"
  | "rate-limited"
  | "ticket-failed"
  | "flooding"
  | "replaced"
  | "signed-out"
  | "wake"
  | "user";
export const SERVER_CLOSE_REASONS: ReadonlyMap<number, string> = new Map([
  [CLOSE_REPLACED, "replaced"],
  [CLOSE_SIGNED_OUT, "signed-out"],
  [CLOSE_FLOODING, "flooding"],
]);

export type RelayStatus = "connecting" | "online" | "waiting" | "replaced" | "outdated" | "stopped";

export type Socket = Pick<WebSocket, "send" | "close" | "readyState"> & {
  readonly bufferedAmount?: number;
  addEventListener: WebSocket["addEventListener"];
  on(
    event: "unexpected-response",
    listener: (request: unknown, response: UpgradeRefusal) => void,
  ): void;
};

type UpgradeRefusal = Pick<IncomingMessage, "statusCode" | "headers" | "destroy">;

export interface RelayConnectionDeps {
  url(signal: AbortSignal): Promise<string>;
  onOpen(): void;
  onFrame(frame: ServerFrame): void;
  onStatus(status: RelayStatus): void;
  onSignedOut(): void;
  unreachable?(url: string): void;
  failed?(code: string, status?: number): void;
  socket?: (url: string) => Socket;
  retryAfter?: SocketRetryAfter;
  backoff?: (attempt: number) => number;
  now?: () => number;
  heartbeat?: { every: number; wait: number };
}

export interface ActiveSocket {
  readonly socket: Socket;
  readonly origin: string;
  openedAt: number;
}

export function defaultBackoff(attempt: number): number {
  const base = Math.min(30_000, 1000 * 2 ** attempt);
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

export function signedOutRetryMs(retries: number): number {
  return Math.min(SIGNED_OUT_RETRY_MAX_MS, SIGNED_OUT_RETRY_MS * 2 ** retries);
}
