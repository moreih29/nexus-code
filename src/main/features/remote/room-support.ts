import { randomBytes } from "node:crypto";
import { posix, win32 } from "node:path";
import {
  type AccountEvent,
  type Capability,
  type ClientFrame,
  type Delivered,
  EPOCH_BYTES,
  MAX_FRAME_BYTES,
  type RpcMethod,
  type RpcParams,
  type RpcRequest,
} from "../../../../packages/remote-protocol/src";
import { PEER_USAGE_REFRESH_TIMEOUT_MS } from "../../../shared/cli/ui";
import { createLogger } from "../../../shared/log/main";
import type { RoomPeer, RoomState } from "../../../shared/remote/room";
import type { RelayConnectionDeps, RelayRecoveryReason, RelayStopReason } from "./relay-support";
import type { RoomKey } from "./seal";

export const log = createLogger("remote-room");

export const REQUEST_TIMEOUT_MS = 30_000;
export const SLOW_SERVING_MS = 15_000;
export const REPLY_RATE_LIMIT_WINDOW_MS = 15_000;
export const HELD_CHAT_REQUEST_MS = 70_000;
export const HELD_CHAT_REQUESTS: ReadonlySet<RpcMethod> = new Set([
  "chat.configure",
  "chat.command",
  "chat.profile",
  "chat.new",
  "chat.config",
  "chat.mcp",
  "chat.remoteControl",
]);
export const HELLO_RETRY_INTERVAL_MS = 5_000;
export const HELLO_WAIT_MS = 3_000;
export const ROOM_READY_WAIT_MS = 3_000;
export const WARNING_INTERVAL_MS = 30_000;
export const RECENT_REPLY_LIMIT = 200;
export const BUSY_LINGER_MS = 5_000;
export const PEER_PROBE_MS = 5_000;
export const PEER_GONE_GRACE_MS = 5_000;
export const MAX_PROBE_PEERS = 3;

export type RoomWarning =
  | "stale-epoch"
  | "request-timeout"
  | `request-retry-${RetryReason}`
  | "slow-serving"
  | "relay-error"
  | "queue-drop"
  | "queue-stall"
  | "answer-too-large"
  | "answer-unreadable"
  | "message-unreadable"
  | `refused-${string}`;

export const PHONE_PLATFORMS = new Set(["ios", "android", "web"]);

export const FOREIGN_KEY_INTERVAL_MS = 60_000;

export const MAX_PAST_EPOCHS = 4096;

export function newEpoch(): string {
  return randomBytes(EPOCH_BYTES).toString("base64url");
}

export function requestWait<M extends RpcMethod>(method: M, params: RpcParams<M>): number {
  if (method === "profiles.usage" && (params as RpcParams<"profiles.usage">).refresh) {
    return PEER_USAGE_REFRESH_TIMEOUT_MS;
  }
  return HELD_CHAT_REQUESTS.has(method) ? HELD_CHAT_REQUEST_MS : REQUEST_TIMEOUT_MS;
}

export const MAX_MESSAGE_BYTES = Math.floor(((MAX_FRAME_BYTES - 1024) * 3) / 4) - 64;

export function fitsInFrame(message: unknown): boolean {
  return Buffer.byteLength(JSON.stringify(message), "utf8") <= MAX_MESSAGE_BYTES;
}

export class FileReadBudget {
  private active = 0;
  private waiting: Array<{ current: () => boolean; resume: (acquired: boolean) => void }> = [];

  constructor(
    private readonly limit: number,
    private readonly queueLimit: number,
  ) {}

  async acquire(current: () => boolean): Promise<boolean> {
    if (this.active < this.limit) {
      this.active++;
      return true;
    }
    if (this.waiting.length >= this.queueLimit) return false;
    return new Promise<boolean>((resume) => this.waiting.push({ current, resume }));
  }

  cancelWaiting(): void {
    this.waiting = this.waiting.filter((waiter) => {
      if (waiter.current()) return true;
      waiter.resume(false);
      return false;
    });
  }

  release(): void {
    const next = this.waiting.shift();
    if (next) next.resume(true);
    else this.active--;
  }
}

export const FILE_READ_SOCKET_HIGH_WATER = 4 * MAX_FRAME_BYTES;
export const FILE_READ_SOCKET_WAIT_MS = 8_000;

export const BULK_FRAMES = new Set([
  "files.read",
  "files.write.chunk",
  "chat.image",
  "chat.attach",
  "notes.attach",
  "notes.recording.audio",
]);
export const LARGE_READ_REPLY_BYTES = 64 * 1024;
export const LARGE_READ_REPLIES = new Set([
  "profiles.list",
  "profiles.usage",
  "chat.panel",
  "chat.work",
  "chat.workItem",
  "chat.tool",
  "chat.instructions",
  "settings.instructions",
  "chat.entryItem",
  "history.list",
  "notes.list",
  "notes.read",
  "notes.transcript",
  "notes.voiceNames.list",
  "notes.voiceSuggestions.list",
  "layout.get",
  "agentView.get",
  "browser.permissions",
]);
export const RATE_LIMITED = "the relay is rate limiting this connection";

export const RETRYABLE_READS: ReadonlySet<RpcMethod> = new Set([
  "sessions.list",
  "events.read",
  "profiles.list",
  "profiles.usage",
  "folders.list",
  "history.list",
  "chat.read",
  "chat.peek",
  "chat.settings",
  "chat.commands",
  "chat.panel",
  "chat.tool",
  "chat.instructions",
  "settings.instructions",
  "chat.entryItem",
  "chat.original",
  "chat.wait",
  "chat.image",
  "chat.fileSuggestions",
  "chat.runs",
  "chat.work",
  "chat.workItem",
  "chat.run",
  "chat.runRead",
  "chat.rewindPreview",
  "terminal.read",
  "terminal.wait",
  "terminal.shells",
  "files.list",
  "files.read",
  "files.resolve",
  "files.grant",
  "files.find",
  "files.search",
  "git.status",
  "git.diff",
  "git.log",
  "git.show",
  "notes.list",
  "notes.read",
  "notes.transcript",
  "notes.voiceNames.list",
  "layout.get",
  "agentView.get",
  "browser.permissions",
]);

export function readsWholeImage(params: unknown): boolean {
  const { as, path } = (params ?? {}) as { as?: unknown; path?: unknown };
  const image = /\.(png|jpe?g|gif|webp)$/i;
  return (
    as !== "bytes" &&
    typeof path === "string" &&
    (image.test(posix.normalize(path).replace(/\/+$/, "")) ||
      image.test(win32.normalize(path).replace(/\\+$/, "")))
  );
}

export class RpcFailure extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export interface RoomConnection {
  start(): void;
  stop(reason?: RelayStopReason): void;
  send(frame: ClientFrame): boolean;
  readonly bufferedAmount?: number;
  healthy(): void;
  recover(reason: RelayRecoveryReason): void;
}

export interface RemoteRoomDeps {
  readonly self: { id: string; name: string; platform: string };
  readonly room: RoomKey;
  readonly app: { name: string; version: string };
  readonly theme?: () => string | undefined;
  readonly serves: readonly Capability[] | (() => readonly Capability[]);
  connect(
    handlers: Pick<RelayConnectionDeps, "onOpen" | "onFrame" | "onStatus" | "onSignedOut">,
  ): RoomConnection;
  serve(request: {
    from: string;
    id: RpcRequest["id"];
    method: RpcMethod;
    params: unknown;
    isCurrent?: () => boolean;
    signal?: AbortSignal;
    waits?: boolean;
    epoch?: string;
    grants?: boolean;
  }): Promise<unknown>;
  onChange(state: RoomState): void;
  onDisconnect?(peer?: string): void;
  onPresence?(peers: readonly RoomPeer[]): void;
  onNotification?(from: string, method: string, params: unknown): void;
  onForeignKey?(kid: number): void;
  onAccountEvent?(event: AccountEvent): void;
  onPairFrame?(frame: Delivered): void;
  onSignedOut(): void;
  readonly requestTimeoutMs?: number;
}

export type OutboundRequest = RpcRequest & { id: number; method: RpcMethod };
export type RetryReason = "peer-rejoined" | "peer-unavailable" | "local-reconnected";

export interface Pending {
  to: string;
  message: OutboundRequest;
  resolve(result: unknown): void;
  reject(error: Error): void;
  cleanup(): void;
  started: number;
  deadline: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  helloTimer?: ReturnType<typeof setTimeout>;
  attempt?: { peer: string; seq?: number };
  retryReason?: RetryReason;
  retried: boolean;
}

export interface Serving {
  readonly from: string;
  readonly controller: AbortController;
}

export interface SentReply {
  from: string;
  epoch: string;
  id: number | string;
  method: string;
  sentAt: number;
}

export function servingKey(from: string, epoch: string, id: RpcRequest["id"]): string {
  return JSON.stringify([from, epoch, id]);
}

export interface RoomInbox {
  tail: Promise<void>;
  pending: number;
}
