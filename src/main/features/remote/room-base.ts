import {
  ALL_DEVICES,
  type Capability,
  DEFLATE_CODEC,
  type Hello,
  isRpcMethod,
  PROTOCOL_VERSION,
  type RpcError,
  RpcErrorCode,
  type RpcRequest,
  SCHEMA_VERSION,
  type SealedMessage,
  type SenderConnection,
  type ServerFrame,
} from "../../../../packages/remote-protocol/src";
import type { RoomPeer, RoomState, RoomStatus } from "../../../shared/remote/room";
import { shortId } from "../../../shared/util/short-id";
import type { FrameKind, FramePriority, OutgoingFrames } from "./outgoing";
import { type RelayStatus, type RelayStopReason, SOCKET_OPEN_TIMEOUT_MS } from "./relay-support";

import {
  BUSY_LINGER_MS,
  FileReadBudget,
  HELLO_RETRY_INTERVAL_MS,
  log,
  newEpoch,
  type Pending,
  RETRYABLE_READS,
  type RemoteRoomDeps,
  type RetryReason,
  ROOM_READY_WAIT_MS,
  type RoomConnection,
  type RoomInbox,
  type RoomWarning,
  RpcFailure,
  type SentReply,
  type Serving,
  WARNING_INTERVAL_MS,
} from "./room-support";

export abstract class RemoteRoomBase {
  protected readonly connection: RoomConnection;

  protected readonly imageReadBudget = new FileReadBudget(2, 16);

  protected readonly fileReadBudget = new FileReadBudget(8, 32);

  protected status: RoomStatus = "off";

  protected peers = new Map<string, RoomPeer>();

  protected readonly deflaters = new Set<string>();

  protected presenceTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly readyWaiters = new Set<(ready: boolean) => void>();

  protected seq = 0;

  protected greeted = false;

  protected nextId = 1;

  protected readonly pending = new Map<number, Pending>();

  protected readonly gone = new Map<string, ReturnType<typeof setTimeout>>();

  protected readonly serving = new Map<string, Serving>();

  protected epoch = newEpoch();

  protected conn: SenderConnection = { boot: newEpoch(), n: 1 };

  protected readonly heard = new Map<
    string,
    { epoch: string; seq: number; conn?: SenderConnection; departed?: true }
  >();

  protected readonly past = new Set<string>();

  protected outbox = this.makeOutbox();

  protected readonly sentReplies = new Map<number, SentReply>();

  protected inbox: RoomInbox = { tail: Promise.resolve(), pending: 0 };

  protected readonly helloRetryAt = new Map<string, number>();

  protected broadcastHelloAt = -Infinity;

  protected activeAt = -Infinity;

  protected readonly warnedAt = new Map<RoomWarning, number>();

  protected droppedFrames = 0;

  protected rateLimitedFrames = 0;

  protected readonly retriedRequests = new Map<RetryReason, number>();

  protected probe: { peers: Set<string>; timer: ReturnType<typeof setTimeout> } | undefined;

  protected foreignAt = Number.NEGATIVE_INFINITY;

  constructor(protected readonly deps: RemoteRoomDeps) {
    this.connection = deps.connect({
      onOpen: () => {
        this.renew("the connection to the room was lost");
        this.seq = 0;
        this.greeted = false;
        this.presenceTimer = setTimeout(
          () => this.connection.recover("presence-timeout"),
          SOCKET_OPEN_TIMEOUT_MS,
        );
        this.presenceTimer.unref?.();
      },
      onFrame: (frame) => this.onFrame(frame),
      onStatus: (status) => this.onStatus(status),
      onSignedOut: () => deps.onSignedOut(),
    });
  }

  start(): void {
    this.connection.start();
  }

  stop(reason?: RelayStopReason): void {
    this.clearPresenceTimer();
    this.connection.stop(reason);
    this.interruptRequests("left the room");
    this.disconnected();
    this.status = "off";
    this.resetQueues();
    this.cancelQueuedReads();
    this.changed();
  }

  protected finishPending(p: Pending): boolean {
    if (this.pending.get(p.message.id) !== p) return false;
    this.pending.delete(p.message.id);
    this.activeAt = performance.now();
    clearTimeout(p.timer);
    clearTimeout(p.helloTimer);
    p.cleanup();
    return true;
  }

  protected rejectPending(p: Pending, error: unknown): void {
    if (!this.finishPending(p)) return;
    if (error instanceof RpcFailure) this.logRefused("sent", p.message.method, p.to, error.code);
    p.reject(error instanceof Error ? error : new Error(String(error)));
  }

  protected interrupted(p: Pending, why: string, sent = p.attempt?.seq !== undefined): RpcFailure {
    const outcome = sent ? "unknown" : "rejected";
    const data = RETRYABLE_READS.has(p.message.method) ? undefined : { outcome };
    return new RpcFailure(RpcErrorCode.Unavailable, why, data);
  }

  protected interruptRequest(p: Pending, why: string, reason?: RetryReason): void {
    if (reason && !this.gone.has(p.to) && !p.retried && RETRYABLE_READS.has(p.message.method)) {
      if (p.attempt) {
        delete p.attempt;
        p.retryReason = reason;
      }
      return;
    }
    this.rejectPending(p, this.interrupted(p, why));
  }

  protected interruptRequests(why: string, reason?: RetryReason): void {
    for (const p of this.pending.values()) this.interruptRequest(p, why, reason);
  }

  protected renew(why: string): void {
    this.interruptRequests(why, "local-reconnected");
    this.disconnected();
    this.epoch = newEpoch();
    this.conn = { boot: this.conn.boot, n: this.conn.n + 1 };
    this.heard.clear();
    this.past.clear();
    this.helloRetryAt.clear();
    this.broadcastHelloAt = -Infinity;
    this.resetQueues();
    this.cancelQueuedReads();
  }

  state(): RoomState {
    return { status: this.status, peers: [...this.peers.values()] };
  }

  busy(): boolean {
    return (
      this.pending.size > 0 ||
      this.serving.size > 0 ||
      performance.now() - this.activeAt < BUSY_LINGER_MS
    );
  }

  protected connecting(): boolean {
    return this.status === "connecting" || this.status === "waiting";
  }

  async waitUntilReady(signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    if (!this.connecting()) return this.status === "online";
    const ready = await new Promise<boolean>((resolve) => {
      const finish = (ready: boolean) => {
        clearTimeout(timer);
        this.readyWaiters.delete(finish);
        signal?.removeEventListener("abort", abort);
        resolve(ready);
      };
      const abort = () => finish(false);
      const timer = setTimeout(() => finish(false), ROOM_READY_WAIT_MS);
      this.readyWaiters.add(finish);
      signal?.addEventListener("abort", abort, { once: true });
    });
    signal?.throwIfAborted();
    return ready;
  }

  protected serves(): readonly Capability[] {
    const { serves } = this.deps;
    return typeof serves === "function" ? serves() : serves;
  }

  announce(): void {
    if (this.status !== "online" || !this.greeted) return;
    for (const [id, { epoch }] of this.heard) {
      if (this.peers.get(id)?.online !== false) void this.post(id, epoch, this.hello(false));
    }
  }

  protected themeNow(): { theme?: string } {
    const theme = this.deps.theme?.();
    return theme ? { theme } : {};
  }

  protected hello(reply: boolean): Hello {
    return {
      type: "hello",
      protocol: PROTOCOL_VERSION,
      device: this.deps.self,
      app: { ...this.deps.app, ...this.themeNow() },
      serves: [...this.serves()],
      schema: SCHEMA_VERSION,
      codecs: [DEFLATE_CODEC],
      reply,
    };
  }

  protected retryHello(to: string, epoch = this.heard.get(to)?.epoch): void {
    if (this.status !== "online" || this.peers.get(to)?.online !== true) return;
    const now = performance.now();
    if (!epoch) {
      if (now - this.broadcastHelloAt < HELLO_RETRY_INTERVAL_MS) return;
      this.broadcastHelloAt = now;
      void this.post(ALL_DEVICES, null, this.hello(true));
      return;
    }
    if (now - (this.helloRetryAt.get(to) ?? -Infinity) < HELLO_RETRY_INTERVAL_MS) return;
    this.helloRetryAt.set(to, now);
    void this.post(to, epoch, this.hello(true));
  }

  protected warnOccasionally(kind: RoomWarning, message: string): boolean {
    const now = performance.now();
    if (now - (this.warnedAt.get(kind) ?? -Infinity) < WARNING_INTERVAL_MS) return false;
    this.warnedAt.set(kind, now);
    log.warn(message);
    return true;
  }

  protected logRefused(
    way: "sent" | "served",
    method: string,
    peer: string,
    code: number | undefined,
  ): void {
    const name = isRpcMethod(method) ? method : "unknown";
    this.warnOccasionally(
      `refused-${way}-${name}-${code}`,
      `Remote request failed way=${way} method=${name} peer=${shortId(peer)} code=${code}`,
    );
  }

  protected onStatus(status: RelayStatus): void {
    if (status === "online") return;
    this.clearPresenceTimer();
    const wasOnline = this.status === "online";
    this.status = status;
    const reconnecting = this.connecting();
    if (wasOnline || !reconnecting) {
      this.interruptRequests(
        status === "stopped" ? "left the room" : "the connection to the room was lost",
        reconnecting ? "local-reconnected" : undefined,
      );
    }
    if (wasOnline) this.resetQueues();
    this.disconnected();
    for (const peer of this.peers.values()) peer.online = false;
    this.cancelQueuedReads();
    this.changed();
  }

  protected clearPresenceTimer(): void {
    clearTimeout(this.presenceTimer);
    this.presenceTimer = undefined;
  }

  protected abstract answer(
    from: string,
    epoch: string,
    arg2: RpcRequest,
    isCurrent?: () => boolean,
    signal?: AbortSignal,
  ): Promise<{ result: unknown } | { error: RpcError }>;
  protected abstract canSendData(): boolean;
  protected abstract cancelQueuedReads(): void;
  protected abstract changed(): void;
  protected abstract disconnected(peer?: string): void;
  protected abstract handle(
    from: string,
    epoch: string,
    message: SealedMessage,
    localEpoch: string,
  ): Promise<void>;
  protected abstract makeOutbox(): OutgoingFrames;
  protected abstract onFrame(frame: ServerFrame): void;
  protected abstract post(
    to: string,
    peer: string | null,
    message: SealedMessage,
    options?: {
      kind: FrameKind;
      priority: FramePriority;
      wanted?: () => boolean;
      snapshotKey?: string;
      onSending?: (seq: number) => void;
    },
  ): Promise<number | null>;
  protected abstract rejectReply(
    from: string,
    epoch: string,
    arg2: { id: number | string; method: string },
    message: string,
  ): void;
  protected abstract resetQueues(): void;
}
