import {
  ALL_DEVICES,
  PAIR_KID,
  REQUEST_CANCEL,
  type RpcError,
  RpcErrorCode,
  type RpcMethod,
  type RpcNotificationMethod,
  type RpcNotificationParams,
  type RpcParams,
  type RpcRequest,
  type RpcResult,
  type SealedMessage,
} from "../../../../packages/remote-protocol/src";
import { shortId } from "../../../shared/util/short-id";
import { type FrameKind, FramePriority, OutgoingFrames } from "./outgoing";
import { RemoteRoomBase } from "./room-base";

import {
  BULK_FRAMES,
  fitsInFrame,
  HELLO_WAIT_MS,
  MAX_PROBE_PEERS,
  type OutboundRequest,
  PEER_GONE_GRACE_MS,
  PEER_PROBE_MS,
  type Pending,
  RETRYABLE_READS,
  type RetryReason,
  RpcFailure,
  requestWait,
  servingKey,
} from "./room-support";
import { sealMessage } from "./seal";

export abstract class RemoteRoomRequests extends RemoteRoomBase {
  async request<M extends RpcMethod>(
    to: string,
    method: M,
    params: RpcParams<M>,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<RpcResult<M>> {
    signal?.throwIfAborted();
    const id = this.nextId++;
    const message: OutboundRequest = { jsonrpc: "2.0", id, method, params };
    if (!fitsInFrame(message)) {
      throw new RpcFailure(RpcErrorCode.InvalidParams, `${method}: too large to send`);
    }
    const connecting = this.connecting();
    const known = connecting ? this.heard.get(to) : undefined;
    const awaitingReconnect = known !== undefined && !known.departed && RETRYABLE_READS.has(method);
    const ready = !connecting || awaitingReconnect || (await this.waitUntilReady(signal));
    const here = this.status === "online";
    if (!ready || (!here && !awaitingReconnect)) {
      throw new RpcFailure(
        RpcErrorCode.Unavailable,
        "not in the room",
        method === "chat.send" ? { outcome: "rejected" } : undefined,
      );
    }
    const heard = this.heard.get(to);
    const peer = here && !heard?.departed ? heard?.epoch : undefined;
    const online = this.peers.get(to)?.online;
    if (here && (online === false || (!peer && online === undefined))) {
      throw new RpcFailure(
        RpcErrorCode.Unavailable,
        "that device is not in the room",
        method === "chat.send" ? { outcome: "rejected" } : undefined,
      );
    }

    const started = performance.now();
    const wait = timeoutMs ?? this.deps.requestTimeoutMs ?? requestWait(method, params);
    const answer = new Promise<unknown>((resolve, reject) => {
      const abort = () => {
        this.callOff(p);
        this.rejectPending(p, signal?.reason);
      };
      const p: Pending = {
        to,
        message,
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener("abort", abort),
        started,
        deadline: started + wait,
        timer: Number.isFinite(wait) ? setTimeout(() => this.timeoutRequest(p), wait) : undefined,
        retried: false,
      };
      this.pending.set(id, p);
      signal?.addEventListener("abort", abort, { once: true });
      if (peer) {
        this.sendRequest(p, peer);
      } else if (here) {
        p.helloTimer = setTimeout(() => {
          this.rejectPending(p, this.interrupted(p, "that device has not said hello yet"));
        }, HELLO_WAIT_MS);
        this.retryHello(to);
      }
    });
    return (await answer) as RpcResult<M>;
  }

  protected callOff(p: Pending): void {
    if (this.pending.get(p.message.id) !== p || p.attempt?.seq === undefined) return;
    void this.post(
      p.to,
      p.attempt.peer,
      { jsonrpc: "2.0", method: REQUEST_CANCEL, params: { id: p.message.id } },
      { kind: "notification:request.cancel", priority: FramePriority.Request },
    );
  }

  protected peerLeft(peer: string): void {
    const heard = this.heard.get(peer);
    if (heard) heard.departed = true;
    this.helloRetryAt.delete(peer);
    for (const p of this.pending.values()) {
      if (p.to === peer) clearTimeout(p.helloTimer);
    }
    this.gone.set(
      peer,
      setTimeout(() => this.finishPeerDeparture(peer), PEER_GONE_GRACE_MS),
    );
  }

  protected finishPeerDeparture(peer: string): void {
    clearTimeout(this.gone.get(peer));
    this.gone.delete(peer);
    for (const p of this.pending.values()) {
      if (p.to === peer)
        this.rejectPending(p, this.interrupted(p, "that device is not in the room"));
    }
  }

  protected disconnected(peer?: string): void {
    for (const [key, serving] of this.serving) {
      if (peer !== undefined && serving.from !== peer) continue;
      this.serving.delete(key);
      serving.controller.abort(
        new RpcFailure(RpcErrorCode.Unavailable, "the requesting device left the room"),
      );
    }
    this.deps.onDisconnect?.(peer);
  }

  protected async answerServing(
    from: string,
    epoch: string,
    message: RpcRequest,
    current: () => boolean,
  ): Promise<{ result: unknown } | { error: RpcError }> {
    const key = servingKey(from, epoch, message.id);
    const controller = new AbortController();
    this.serving.set(key, { from, controller });
    try {
      const answer = await this.answer(from, epoch, message, current, controller.signal);
      if ("error" in answer && !controller.signal.aborted) {
        this.logRefused("served", message.method, from, answer.error.code);
      }
      return answer;
    } finally {
      if (this.serving.get(key)?.controller === controller) this.serving.delete(key);
      this.activeAt = performance.now();
    }
  }

  protected timeoutRequest(p: Pending): void {
    if (!this.finishPending(p)) return;
    const {
      to,
      attempt,
      started,
      message: { method },
    } = p;
    p.reject(this.interrupted(p, `${method}: no answer in time`));
    this.warnOccasionally(
      "request-timeout",
      `Remote request timed out method=${method} peer=${shortId(to)} elapsedMs=${Math.round(performance.now() - started)}`,
    );
    if (attempt?.seq !== undefined && !this.gone.has(to)) {
      this.retryHello(to, this.heard.get(to)?.epoch ?? attempt.peer);
      this.probePeerPath(to);
    }
  }

  protected sendRequest(p: Pending, peer: string): void {
    if (performance.now() >= p.deadline) {
      this.timeoutRequest(p);
      return;
    }
    const { to, retryReason } = p;
    const { method } = p.message;
    if (retryReason) {
      this.pending.delete(p.message.id);
      p.message = { ...p.message, id: this.nextId++ };
      this.pending.set(p.message.id, p);
      p.retried = true;
      delete p.retryReason;
      if (!fitsInFrame(p.message)) {
        this.rejectPending(
          p,
          new RpcFailure(RpcErrorCode.InvalidParams, `${method}: too large to send`),
        );
        return;
      }
    }
    clearTimeout(p.helloTimer);
    delete p.helloTimer;
    const attempt: NonNullable<Pending["attempt"]> = { peer };
    p.attempt = attempt;
    const current = () => this.pending.get(p.message.id) === p && p.attempt === attempt;
    void this.post(to, peer, p.message, {
      kind: `request:${method}`,
      priority:
        method === "files.read"
          ? FramePriority.Request
          : this.bulkPriority(method, FramePriority.Request),
      wanted: () => current() && !this.gone.has(to) && performance.now() < p.deadline,
      onSending: (seq) => {
        attempt.seq = seq;
        if (retryReason) this.logRetry(p, retryReason);
      },
    }).then(
      (seq) => {
        if (seq !== null || !current() || this.gone.has(to)) return;
        if (performance.now() >= p.deadline) {
          this.timeoutRequest(p);
          return;
        }
        const why = this.status === "online" ? "the relay send queue is busy" : "not in the room";
        this.rejectPending(p, this.interrupted(p, why, false));
      },
      (error) => {
        if (current()) this.rejectPending(p, error);
      },
    );
  }

  protected logRetry(p: Pending, reason: RetryReason): void {
    const count = (this.retriedRequests.get(reason) ?? 0) + 1;
    const logged = this.warnOccasionally(
      `request-retry-${reason}`,
      `Remote read retried method=${p.message.method} peer=${shortId(p.to)} reason=${reason} attempt=2 count=${count}`,
    );
    this.retriedRequests.set(reason, logged ? 0 : count);
  }

  protected resumeRequests(from: string, epoch: string): void {
    if (this.gone.has(from)) return;
    for (const p of this.pending.values()) {
      if (p.to === from && !p.attempt) this.sendRequest(p, epoch);
    }
  }

  async notify<M extends RpcNotificationMethod>(
    to: string,
    method: M,
    params: RpcNotificationParams<M>,
  ): Promise<boolean> {
    const message: SealedMessage = { jsonrpc: "2.0", method, params };
    const peer = this.heard.get(to)?.epoch;
    if (!peer || !fitsInFrame(message)) return false;
    return (
      (await this.post(to, peer, message, {
        kind: `notification:${method}`,
        priority: FramePriority.Watch,
        ...(method === "sessions.update"
          ? { snapshotKey: `${to}|${method}|${params.watchId}` }
          : {}),
      })) !== null
    );
  }

  async sendPair(
    to: string,
    seal: (routing: { from: string; to: string; seq: number }) => Promise<{
      nonce: string;
      box: string;
    }>,
  ): Promise<boolean> {
    const epoch = this.epoch;
    const sent = await this.outbox.push({
      kind: "pairing",
      priority: FramePriority.Hello,
      wanted: () => this.epoch === epoch && this.status === "online",
      send: async (current) => {
        const seq = ++this.seq;
        const sealed = await seal({ from: this.deps.self.id, to, seq });
        return current() && this.connection.send({ t: "send", to, seq, kid: PAIR_KID, ...sealed })
          ? seq
          : null;
      },
    });
    return sent !== null;
  }

  protected post(
    to: string,
    peer: string | null,
    message: SealedMessage,
    options: {
      kind: FrameKind;
      priority: FramePriority;
      wanted?: () => boolean;
      snapshotKey?: string;
      onSending?: (seq: number) => void;
    } = { kind: "hello", priority: FramePriority.Hello },
  ): Promise<number | null> {
    const { epoch, conn } = this;
    const sent = this.outbox.push({
      kind: options.kind,
      priority: options.priority,
      ...(options.snapshotKey ? { snapshotKey: options.snapshotKey } : {}),
      wanted: () => this.status === "online" && options.wanted?.() !== false,
      send: async (current) => {
        const seq = ++this.seq;
        const frame = await sealMessage({
          room: this.deps.room,
          from: this.deps.self.id,
          to,
          seq,
          envelope: { epoch, conn, peer, message },
          compress: to !== ALL_DEVICES && !("type" in message) && this.deflaters.has(to),
        });
        if (!current()) return null;
        options.onSending?.(seq);
        return this.connection.send(frame) ? seq : null;
      },
    });
    void sent.catch(() => {});
    return sent;
  }

  protected bulkPriority(method: string, otherwise: FramePriority): FramePriority {
    return BULK_FRAMES.has(method) ? FramePriority.Data : otherwise;
  }

  protected makeOutbox(): OutgoingFrames {
    return new OutgoingFrames(
      () => {
        this.droppedFrames++;
        if (
          this.warnOccasionally(
            "queue-drop",
            `Relay send queue dropped frames count=${this.droppedFrames} queuedFrames=${this.outbox.size}`,
          )
        ) {
          this.droppedFrames = 0;
        }
      },
      (elapsed) => this.stalled("outbox", elapsed, this.outbox.size + 1),
      () => this.canSendData(),
    );
  }

  protected resetQueues(): void {
    for (const timer of this.gone.values()) clearTimeout(timer);
    this.gone.clear();
    this.inbox = { tail: Promise.resolve(), pending: 0 };
    this.outbox.close();
    this.outbox = this.makeOutbox();
    this.sentReplies.clear();
    this.clearProbe();
  }

  protected stalled(queue: "inbox" | "outbox", elapsed: number, frames: number): void {
    this.warnOccasionally(
      "queue-stall",
      `Relay reconnect reason=${queue}-stalled elapsedMs=${Math.round(elapsed)} queuedFrames=${frames} pendingRequests=${this.pending.size}`,
    );
    this.connection.recover(`${queue}-stalled`);
  }

  protected probePeerPath(to: string): void {
    if (this.probe || this.status !== "online") return;
    const peers = new Set<string>();
    for (const id of [to, ...this.heard.keys()]) {
      if (this.peers.get(id)?.online) peers.add(id);
      if (peers.size === MAX_PROBE_PEERS) break;
    }
    if (peers.size < 2) return;
    const started = performance.now();
    this.probe = {
      peers,
      timer: setTimeout(() => {
        this.clearProbe();
        const stillOnline = [...peers].filter((id) => this.peers.get(id)?.online).length;
        if (stillOnline < 2) return;
        this.warnOccasionally(
          "queue-stall",
          `Relay reconnect reason=peer-probes-unanswered elapsedMs=${Math.round(performance.now() - started)} peers=${stillOnline} queuedFrames=${this.outbox.size} pendingRequests=${this.pending.size}`,
        );
        this.connection.recover("peer-probes-unanswered");
      }, PEER_PROBE_MS),
    };
    for (const id of peers) {
      const epoch = this.heard.get(id)?.epoch;
      if (epoch) this.retryHello(id, epoch);
    }
  }

  protected clearProbe(): void {
    if (this.probe) clearTimeout(this.probe.timer);
    this.probe = undefined;
  }
}
