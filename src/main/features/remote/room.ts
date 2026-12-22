import {
  type Capability,
  DEFLATE_CODEC,
  FILE_GRANTS_SCHEMA,
  isRpcMethod,
  REQUEST_CANCEL,
  RequestCancelSchema,
  RPC_METHODS,
  RPC_NOTIFICATIONS,
  type RpcError,
  RpcErrorCode,
  type RpcNotificationMethod,
  type RpcRequest,
  type SealedMessage,
  UNTIMED_CONSENT_SCHEMA,
} from "../../../../packages/remote-protocol/src";
import { speaks } from "../../../shared/remote/room";
import { shortId } from "../../../shared/util/short-id";
import {
  validationErrorMessage,
  validationErrorOptions,
} from "../../../shared/validation/error-message";
import { FramePriority } from "./outgoing";
import { RemoteRoomFrames } from "./room-frames";
import {
  FILE_READ_SOCKET_HIGH_WATER,
  FILE_READ_SOCKET_WAIT_MS,
  LARGE_READ_REPLIES,
  LARGE_READ_REPLY_BYTES,
  log,
  MAX_MESSAGE_BYTES,
  PHONE_PLATFORMS,
  RECENT_REPLY_LIMIT,
  RpcFailure,
  readsWholeImage,
  SLOW_SERVING_MS,
  servingKey,
} from "./room-support";

export {
  FOREIGN_KEY_INTERVAL_MS,
  fitsInFrame,
  MAX_MESSAGE_BYTES,
  PEER_GONE_GRACE_MS,
  REQUEST_TIMEOUT_MS,
  type RemoteRoomDeps,
  ROOM_READY_WAIT_MS,
  type RoomConnection,
  RpcFailure,
} from "./room-support";

export class RemoteRoom extends RemoteRoomFrames {
  protected async handle(
    from: string,
    epoch: string,
    message: SealedMessage,
    localEpoch: string,
  ): Promise<void> {
    if ("type" in message) {
      if (!message.reply && this.probe?.peers.has(from)) this.clearProbe();
      const peer = this.peers.get(from) ?? {
        id: from,
        name: message.device.name,
        platform: message.device.platform,
        online: true,
      };
      if (message.codecs?.includes(DEFLATE_CODEC)) this.deflaters.add(from);
      else this.deflaters.delete(from);
      this.peers.set(from, {
        ...peer,
        app: message.app,
        serves: message.serves,
        ...(message.schema ? { schema: message.schema } : {}),
      });
      this.changed();
      if (message.reply) void this.post(from, epoch, this.hello(false));
      if (peer.online && !this.gone.has(from)) {
        const heard = this.heard.get(from);
        if (heard) delete heard.departed;
        this.resumeRequests(from, epoch);
      }
      return;
    }
    if ("method" in message && "id" in message) {
      const current = () =>
        this.status === "online" &&
        this.epoch === localEpoch &&
        this.heard.get(from)?.epoch === epoch &&
        this.peers.get(from)?.online === true;
      if (message.method === "files.read" || message.method === "files.resolve") {
        const budget = readsWholeImage(message.params) ? this.imageReadBudget : this.fileReadBudget;
        if (!current()) return;
        if (!(await budget.acquire(current))) {
          if (!current()) return;
          await this.reply(
            from,
            epoch,
            message,
            {
              error: {
                code: RpcErrorCode.Unavailable,
                message: "the host is busy reading files",
              },
            },
            current,
          );
          return;
        }
        try {
          const writable = await this.waitForFileReadSocket(current);
          if (!current()) return;
          if (!writable) {
            this.rejectReply(from, epoch, message, "the relay send buffer is busy");
            return;
          }
          const answer = await this.answerServing(from, epoch, message, current);
          if (current()) await this.reply(from, epoch, message, answer, current);
        } finally {
          budget.release();
        }
        return;
      }
      if (!current()) return;
      const answer = await this.answerServing(from, epoch, message, current);
      if (current()) await this.reply(from, epoch, message, answer, current);
      return;
    }
    if ("method" in message) {
      const method = message.method;
      if (method === REQUEST_CANCEL) {
        const cancel = RequestCancelSchema.safeParse(message.params);
        if (cancel.success) this.callOffServing(servingKey(from, epoch, cancel.data.id));
        return;
      }
      if (!Object.hasOwn(RPC_NOTIFICATIONS, method)) return;
      const parsed = RPC_NOTIFICATIONS[method as RpcNotificationMethod].safeParse(message.params);
      if (parsed.success) this.deps.onNotification?.(from, method, parsed.data);
      return;
    }
    const p = typeof message.id === "number" ? this.pending.get(message.id) : undefined;
    if (!p || p.to !== from || p.attempt?.peer !== epoch || p.attempt.seq === undefined) return;
    if (performance.now() >= p.deadline) {
      this.timeoutRequest(p);
      return;
    }
    if (this.probe?.peers.has(from)) this.clearProbe();
    this.finishPending(p);
    if ("error" in message) {
      this.logRefused("sent", p.message.method, from, message.error.code);
      p.reject(new RpcFailure(message.error.code, message.error.message, message.error.data));
      return;
    }
    const result = RPC_METHODS[p.message.method].result.safeParse(message.result);
    if (result.success) {
      p.resolve(result.data);
      return;
    }
    this.warnOccasionally(
      "answer-unreadable",
      `Remote answer did not match the protocol method=${p.message.method} peer=${shortId(from)} schema=${this.peers.get(from)?.schema ?? "none"} at=${result.error.issues[0]?.path.filter((key) => typeof key === "number" || /^[a-zA-Z]{1,32}$/.test(String(key))).join(".") ?? ""}`,
    );
    p.reject(
      new RpcFailure(
        RpcErrorCode.InternalError,
        `${p.message.method}: an answer not of the protocol`,
      ),
    );
  }

  protected canSendData(): boolean {
    return (this.connection.bufferedAmount ?? 0) <= FILE_READ_SOCKET_HIGH_WATER;
  }

  protected async waitForFileReadSocket(current: () => boolean): Promise<boolean> {
    const started = performance.now();
    while (current() && !this.canSendData()) {
      if (performance.now() - started >= FILE_READ_SOCKET_WAIT_MS) return false;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    return current();
  }

  protected async reply(
    from: string,
    epoch: string,
    request: { id: number | string; method: string },
    answer: { result: unknown } | { error: RpcError },
    current?: () => boolean,
  ): Promise<number | null> {
    const reply: SealedMessage = { jsonrpc: "2.0", id: request.id, ...answer };
    const bytes = Buffer.byteLength(JSON.stringify(reply), "utf8");
    const fits = bytes <= MAX_MESSAGE_BYTES;
    if (!fits) {
      this.warnOccasionally(
        "answer-too-large",
        `Remote answer too large to send method=${isRpcMethod(request.method) ? request.method : "unknown"} peer=${shortId(from)} bytes=${bytes}`,
      );
    }
    let priority = FramePriority.Reply;
    if (fits && "result" in answer) {
      if (bytes >= LARGE_READ_REPLY_BYTES && LARGE_READ_REPLIES.has(request.method)) {
        priority = FramePriority.Data;
      } else {
        priority = this.bulkPriority(request.method, FramePriority.Reply);
      }
    }
    const localEpoch = this.epoch;
    const sent = await this.post(
      from,
      epoch,
      fits
        ? reply
        : {
            jsonrpc: "2.0",
            id: request.id,
            error: {
              code: RpcErrorCode.InternalError,
              message: `${request.method}: the answer is too large to send`,
            },
          },
      {
        kind: `reply:${isRpcMethod(request.method) ? request.method : "unknown"}`,
        priority,
        ...(current ? { wanted: current } : {}),
        onSending: (seq) => {
          if (this.sentReplies.size >= RECENT_REPLY_LIMIT) {
            const oldest = this.sentReplies.keys().next().value;
            if (oldest !== undefined) this.sentReplies.delete(oldest);
          }
          this.sentReplies.set(seq, {
            from,
            epoch,
            id: request.id,
            method: request.method,
            sentAt: performance.now(),
          });
        },
      },
    );
    if (
      sent === null &&
      priority === FramePriority.Data &&
      this.epoch === localEpoch &&
      current?.() !== false
    ) {
      this.rejectReply(from, epoch, request, "the relay send queue is busy");
    }
    return sent;
  }

  protected rejectReply(
    from: string,
    epoch: string,
    { id, method }: { id: number | string; method: string },
    message: string,
  ): void {
    if (this.status !== "online" || this.heard.get(from)?.epoch !== epoch) return;
    void this.post(
      from,
      epoch,
      {
        jsonrpc: "2.0",
        id,
        error: {
          code: RpcErrorCode.Unavailable,
          message,
          ...(method === "chat.send" ? { data: { outcome: "unknown" } } : {}),
        },
      },
      { kind: `reply:${isRpcMethod(method) ? method : "unknown"}`, priority: FramePriority.Reply },
    );
  }

  protected cancelQueuedReads(): void {
    this.imageReadBudget.cancelWaiting();
    this.fileReadBudget.cancelWaiting();
  }

  protected callOffServing(key: string): void {
    const serving = this.serving.get(key);
    if (!serving) return;
    this.serving.delete(key);
    serving.controller.abort(
      new RpcFailure(RpcErrorCode.Unavailable, "the requesting device called it off"),
    );
  }

  protected async answer(
    from: string,
    epoch: string,
    { id, method, params }: RpcRequest,
    isCurrent?: () => boolean,
    signal?: AbortSignal,
  ): Promise<{ result: unknown } | { error: RpcError }> {
    if (!isRpcMethod(method)) {
      return { error: { code: RpcErrorCode.MethodNotFound, message: `no method ${method}` } };
    }
    const spec = RPC_METHODS[method];
    const parsed = spec.params.safeParse(params ?? {}, validationErrorOptions);
    const byAgent =
      typeof params === "object" &&
      params !== null &&
      (params as { from?: unknown }).from !== undefined;
    if (byAgent && parsed.success && (parsed.data as { from?: unknown }).from === undefined) {
      return {
        error: { code: RpcErrorCode.Forbidden, message: `${method} is not taken from agents` },
      };
    }
    if (byAgent && PHONE_PLATFORMS.has(this.peers.get(from)?.platform ?? "")) {
      return {
        error: {
          code: RpcErrorCode.Forbidden,
          message: "agents' requests are not taken from a phone",
        },
      };
    }
    const serves = this.serves();
    const anywhere = parsed.success && (parsed.data as { anywhere?: true }).anywhere === true;
    const capability =
      anywhere && (method === "files.write.begin" || method === "files.mkdir")
        ? "terminal.control"
        : spec.capability;
    if (
      anywhere &&
      (method === "files.list" || method === "files.read") &&
      !serves.includes("terminal.control")
    ) {
      return {
        error: {
          code: RpcErrorCode.Forbidden,
          message: "file access outside the workspace requires terminal control",
        },
      };
    }
    if (
      !serves.includes(capability as Capability) ||
      (method === "chat.peek" && !serves.includes("chat.read"))
    ) {
      return { error: { code: RpcErrorCode.Forbidden, message: `${method} is not served here` } };
    }
    if (byAgent && !serves.includes("agents")) {
      return {
        error: {
          code: RpcErrorCode.Forbidden,
          message: "control by agents is off there (Settings › Remote)",
        },
      };
    }
    if (!parsed.success) {
      return {
        error: { code: RpcErrorCode.InvalidParams, message: validationErrorMessage(parsed.error) },
      };
    }
    const started = performance.now();
    const slow = setTimeout(() => {
      const elapsed = Math.round(performance.now() - started);
      this.warnOccasionally(
        "slow-serving",
        `Still serving remote request method=${method} peer=${shortId(from)} elapsedMs=${elapsed}`,
      );
    }, SLOW_SERVING_MS);
    slow.unref?.();
    try {
      return {
        result: await this.deps.serve({
          from,
          id,
          method,
          params: parsed.data,
          ...(isCurrent ? { isCurrent } : {}),
          ...(signal ? { signal } : {}),
          ...(speaks(this.peers.get(from)?.schema, UNTIMED_CONSENT_SCHEMA) ? { waits: true } : {}),
          epoch,
          ...(speaks(this.peers.get(from)?.schema, FILE_GRANTS_SCHEMA) ? { grants: true } : {}),
        }),
      };
    } catch (error) {
      if (error instanceof RpcFailure) {
        return {
          error: {
            code: error.code,
            message: error.message,
            ...(error.data !== undefined ? { data: error.data } : {}),
          },
        };
      }
      log.warn(
        `Serving ${method} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      );
      return {
        error: { code: RpcErrorCode.InternalError, message: "the device could not answer" },
      };
    } finally {
      clearTimeout(slow);
    }
  }

  protected changed(): void {
    this.deps.onChange(this.state());
    if (!this.connecting()) {
      for (const finish of this.readyWaiters) finish(this.status === "online");
    }
  }
}
