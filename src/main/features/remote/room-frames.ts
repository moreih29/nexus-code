import {
  ALL_DEVICES,
  type Delivered,
  isRpcMethod,
  olderConnection,
  PAIR_KID,
  type RelayError,
  type SenderConnection,
  type ServerFrame,
} from "../../../../packages/remote-protocol/src";
import type { RoomPeer } from "../../../shared/remote/room";
import { shortId } from "../../../shared/util/short-id";
import { frameStallDeadline } from "./frame-stall";
import { RemoteRoomRequests } from "./room-requests";

import {
  FOREIGN_KEY_INTERVAL_MS,
  log,
  MAX_PAST_EPOCHS,
  RATE_LIMITED,
  REPLY_RATE_LIMIT_WINDOW_MS,
  RETRYABLE_READS,
  type RoomInbox,
} from "./room-support";
import { openMessage } from "./seal";

export abstract class RemoteRoomFrames extends RemoteRoomRequests {
  protected onFrame(frame: ServerFrame): void {
    if (frame.t === "presence") {
      if (this.status !== "online" && this.presenceTimer === undefined) return;
      this.clearPresenceTimer();
      this.connection.healthy();
      const next = new Map<string, RoomPeer>();
      for (const d of frame.devices) {
        if (d.id === frame.self) continue;
        const known = this.peers.get(d.id);
        next.set(d.id, {
          id: d.id,
          name: d.alias || d.name,
          ...(d.alias ? { hostName: d.name } : {}),
          platform: d.platform,
          online: d.online,
          ...(known?.app ? { app: known.app } : {}),
          ...(known?.serves ? { serves: known.serves } : {}),
          ...(known?.online && known.schema ? { schema: known.schema } : {}),
          ...(known?.rejoins ? { rejoins: known.rejoins } : {}),
        });
      }
      for (const peer of this.peers.values()) {
        if (peer.online && !next.get(peer.id)?.online) {
          this.disconnected(peer.id);
          this.peerLeft(peer.id);
        }
      }
      for (const id of this.gone.keys()) {
        if (next.get(id)?.online) this.finishPeerDeparture(id);
      }
      const previous = this.peers;
      this.peers = next;
      this.status = "online";
      this.deps.onPresence?.([...next.values()]);
      for (const id of this.helloRetryAt.keys()) if (!next.has(id)) this.helloRetryAt.delete(id);
      this.cancelQueuedReads();
      if (!this.greeted) {
        this.greeted = true;
        void this.post(ALL_DEVICES, null, this.hello(true));
      } else {
        for (const p of this.pending.values()) {
          if (!p.attempt && !previous.get(p.to)?.online) this.retryHello(p.to);
        }
      }
      this.changed();
      return;
    }
    if (frame.t === "message") {
      const inbox = this.inbox;
      inbox.pending++;
      inbox.tail = inbox.tail
        .then(() => this.take(frame, inbox))
        .catch(() => log.warn("Could not process a relay message"))
        .finally(() => {
          inbox.pending--;
        });
      return;
    }
    if (frame.t === "account") {
      this.deps.onAccountEvent?.(frame);
      return;
    }
    this.relayError(frame);
  }

  protected relayError({ code, seq }: RelayError): void {
    if (code === "unauthorized") return;
    const limited = code === "rate-limited";
    if (limited) {
      this.rateLimitedFrames++;
      this.outbox.rateLimited();
      this.clearProbe();
    }
    if (
      code !== "no-such-device" &&
      this.warnOccasionally(
        "relay-error",
        `Relay rejected frame code=${code} rateLimited=${this.rateLimitedFrames} queuedFrames=${this.outbox.size} pendingRequests=${this.pending.size}`,
      )
    )
      this.rateLimitedFrames = 0;
    if (seq === undefined) return;

    for (const p of this.pending.values()) {
      if (p.attempt?.seq !== seq) continue;
      if (
        code === "no-such-device" &&
        !this.gone.has(p.to) &&
        !p.retried &&
        RETRYABLE_READS.has(p.message.method)
      ) {
        this.interruptRequest(p, "that device is not in the room", "peer-unavailable");
        this.retryHello(p.to);
        return;
      }
      const why = limited
        ? RATE_LIMITED
        : code === "no-such-device"
          ? "that device is not in the room"
          : "the relay rejected the request frame";
      this.rejectPending(p, this.interrupted(p, why, false));
      return;
    }
    const reply = this.sentReplies.get(seq);
    this.sentReplies.delete(seq);
    if (limited && reply && performance.now() - reply.sentAt < REPLY_RATE_LIMIT_WINDOW_MS) {
      this.rejectReply(reply.from, reply.epoch, reply, RATE_LIMITED);
    }
  }

  protected async take(frame: Delivered, inbox: RoomInbox): Promise<void> {
    if (inbox !== this.inbox || this.status !== "online") return;
    if (frame.to !== this.deps.self.id && frame.to !== ALL_DEVICES) return;
    if (frame.kid === PAIR_KID) {
      if (frame.to === this.deps.self.id) this.deps.onPairFrame?.(frame);
      return;
    }
    const { expiry, cancel } = frameStallDeadline((elapsed) => {
      if (inbox === this.inbox) this.stalled("inbox", elapsed, inbox.pending);
    });
    const envelope = await Promise.race([expiry, openMessage(this.deps.room, frame)]).finally(
      cancel,
    );
    if (inbox !== this.inbox) return;
    if (!envelope) {
      this.warnOccasionally(
        "message-unreadable",
        `Could not open a remote message peer=${shortId(frame.from)} sameKey=${frame.kid === this.deps.room.kid}`,
      );
      if (frame.kid > this.deps.room.kid) this.foreignKey(frame.kid);
      return;
    }
    const { message } = envelope;
    const hello = "type" in message ? message : null;
    if (hello && hello.device.id !== frame.from) return;
    if (frame.to === ALL_DEVICES || envelope.peer !== this.epoch) {
      if (hello) void this.post(frame.from, envelope.epoch, this.hello(true));
      else if (frame.to === this.deps.self.id && "method" in message && "id" in message) {
        const method = isRpcMethod(message.method) ? message.method : "unknown";
        this.warnOccasionally(
          "stale-epoch",
          `Dropped request for stale epoch method=${method} peer=${shortId(frame.from)}`,
        );
        if (!this.past.has(`${frame.from}|${envelope.epoch}`)) {
          this.retryHello(frame.from, envelope.epoch);
        }
      }
      return;
    }
    if (!this.fresh(frame.from, envelope.epoch, frame.seq, envelope.conn)) return;
    void this.handle(frame.from, envelope.epoch, message, this.epoch).catch(() => {
      this.warnOccasionally("relay-error", "Could not handle a remote room message");
    });
  }

  protected fresh(from: string, epoch: string, seq: number, conn?: SenderConnection): boolean {
    const heard = this.heard.get(from);
    if (heard?.epoch === epoch) {
      if (seq <= heard.seq) return false;
    } else {
      if (this.past.has(`${from}|${epoch}`)) return false;
      if (olderConnection(conn, heard?.conn)) return false;
      if (heard) this.past.add(`${from}|${heard.epoch}`);
    }
    this.heard.set(from, { ...heard, epoch, seq, conn });
    if (this.past.size > MAX_PAST_EPOCHS) {
      this.renew("the room started over");
      void this.post(ALL_DEVICES, null, this.hello(true));
      return false;
    }
    if (heard && heard.epoch !== epoch) this.rejoined(from, epoch);
    return true;
  }

  protected rejoined(from: string, epoch: string): void {
    for (const p of this.pending.values()) {
      if (p.to === from && p.attempt && p.attempt.peer !== epoch) {
        this.interruptRequest(p, "the device reconnected to the room", "peer-rejoined");
      }
    }
    this.disconnected(from);
    this.cancelQueuedReads();
    const peer = this.peers.get(from);
    if (!peer) return;
    this.peers.set(from, { ...peer, rejoins: (peer.rejoins ?? 0) + 1 });
    this.changed();
  }

  protected foreignKey(kid: number): void {
    const now = Date.now();
    if (now - this.foreignAt < FOREIGN_KEY_INTERVAL_MS) return;
    this.foreignAt = now;
    this.deps.onForeignKey?.(kid);
  }
}
