import * as crypto from "node:crypto";
import type { WebContents } from "electron";
import type { z } from "zod";
import {
  type IpcStreamStartResult,
  ipcErr,
  ipcOk,
  isIpcErrResult,
} from "../../../shared/ipc/result";
import {
  validationErrorMessage,
  validationErrorOptions,
} from "../../../shared/validation/error-message";
import { timed } from "../busy-notes";
import { agentCallError } from "./agent-errors";
import { fsCallError } from "./fs-errors";
import { noteIpcResult, noteIpcThrow } from "./recent-failures";

import {
  type ChannelDef,
  channels,
  IpcValidationError,
  type PendingStream,
  pendingCallControllers,
  pendingStreamControllers,
  type RegisterChannelDef,
} from "./router-state";
import {
  callBugDetail,
  cancelStream,
  closeStreamGenerator,
  createCallContext,
  detachStream,
  getStreamDescriptor,
  rememberPreCanceledRequest,
  reportCallBug,
  requestKey,
  runStream,
  trackSender,
} from "./router-streams";

export function register<C extends string>(channelName: C, def: RegisterChannelDef<C>): void {
  channels.set(channelName, def as ChannelDef);
}

export function setupRouter(): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ipcMain } = require("electron") as typeof import("electron");
  ipcMain.on("ipc:cancel", (event: import("electron").IpcMainEvent, requestId: unknown) => {
    if (typeof requestId !== "string" || requestId.length === 0) return;
    const key = requestKey(event, requestId);
    const pending = pendingCallControllers.get(key);
    if (pending) {
      pending.abort();
      return;
    }
    const pendingStream = pendingStreamControllers.get(key);
    if (pendingStream) {
      cancelStream(key, pendingStream);
      return;
    }
    rememberPreCanceledRequest(key);
  });
  ipcMain.handle(
    "ipc:call",
    async (
      event: import("electron").IpcMainInvokeEvent,
      channelName: string,
      method: string,
      args: unknown,
      requestId?: unknown,
    ) => {
      const channel = channels.get(channelName);
      const methods = channel?.call;
      const handler = methods && Object.hasOwn(methods, method) ? methods[method] : undefined;
      if (typeof handler !== "function") {
        return ipcErr("invalid-args", `Unknown IPC call: ${channelName}.${method}`, {
          category: "invalid-input",
        });
      }
      const correlationId = crypto.randomUUID();
      const callContext = createCallContext(
        event,
        requestId,
        correlationId,
        channel?.keepOnRendererClose?.includes(method) ?? false,
      );
      const procedure = `${channelName}.${method}`;
      try {
        const result = await timed(`ipc ${procedure}`, () => handler(args, callContext.ctx));
        if (isIpcErrResult(result)) noteIpcResult(channelName, method, result);
        if (isIpcErrResult(result) && result.category === "bug") {
          return {
            ...result,
            ...reportCallBug(procedure, correlationId, result.message),
            kind: result.kind,
          };
        }
        return result;
      } catch (error) {
        if (error instanceof IpcValidationError) {
          return ipcErr("invalid-args", error.message, { category: "invalid-input" });
        }
        const expected = fsCallError(error) ?? agentCallError(error);
        if (expected) {
          noteIpcResult(channelName, method, expected);
          return expected;
        }
        noteIpcThrow(channelName, method, error);
        return reportCallBug(procedure, correlationId, callBugDetail(error));
      } finally {
        callContext.release?.();
      }
    },
  );
  ipcMain.handle(
    "ipc:streamStart",
    async (
      event: import("electron").IpcMainInvokeEvent,
      channelName: string,
      method: string,
      args: unknown,
    ): Promise<IpcStreamStartResult> => {
      const methods = channels.get(channelName)?.stream;
      const handler = methods && Object.hasOwn(methods, method) ? methods[method] : undefined;
      const descriptor = getStreamDescriptor(channelName, method);
      if (typeof handler !== "function" || !descriptor) {
        return ipcErr("invalid-args", `Unknown IPC stream: ${channelName}.${method}`, {
          category: "invalid-input",
        });
      }
      const streamId = crypto.randomUUID();
      const key = requestKey(event, streamId);
      const pendingStream: PendingStream = {
        controller: new AbortController(),
        cancelMode: descriptor.cancelMode ?? "router",
        sender: event.sender,
        streamId,
        closed: false,
        errorSent: false,
        generatorDone: false,
      };
      pendingStreamControllers.set(key, pendingStream);
      pendingStream.releaseSender = trackSender(event.sender, () => {
        detachStream(key, pendingStream);
        pendingStream.controller.abort();
        void closeStreamGenerator(pendingStream);
      });
      setImmediate(() => {
        void runStream(key, pendingStream, descriptor, handler, args);
      });
      return ipcOk({ streamId });
    },
  );
}

const excludedFromBroadcast = new Set<number>();

export function excludeFromBroadcast(wc: WebContents): void {
  if (excludedFromBroadcast.has(wc.id)) return;
  excludedFromBroadcast.add(wc.id);
  wc.once("destroyed", () => {
    excludedFromBroadcast.delete(wc.id);
  });
}

export function broadcast(channelName: string, event: string, args: unknown): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { webContents } = require("electron") as typeof import("electron");
  const all = webContents.getAllWebContents();
  for (const wc of all) {
    if (wc.isDestroyed() || excludedFromBroadcast.has(wc.id)) continue;
    try {
      wc.send("ipc:event", channelName, event, args);
    } catch {}
  }
}

export function validateArgs<T extends z.ZodType>(schema: T, args: unknown): z.infer<T> {
  const parsed = schema.safeParse(args, validationErrorOptions);
  if (!parsed.success) {
    throw new IpcValidationError(
      `ipc:call — invalid args: ${validationErrorMessage(parsed.error)}`,
    );
  }
  return parsed.data as z.infer<T>;
}
