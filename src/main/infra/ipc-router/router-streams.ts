import * as crypto from "node:crypto";
import type { WebContents } from "electron";
import type { z } from "zod";
import { createAbortError } from "../../../shared/abort";
import type { AppError } from "../../../shared/error/app-error";
import { IPC_GIT_ERROR_MARK, type IpcGitErrorPayload } from "../../../shared/git/error-ipc";
import { ipcContract } from "../../../shared/ipc/contract";
import { type IpcErrResult, ipcErr, isIpcErrResult } from "../../../shared/ipc/result";
import { redactLogSecrets } from "../../../shared/log/redact-secrets";
import {
  validationErrorMessage,
  validationErrorOptions,
} from "../../../shared/validation/error-message";
import { GitError } from "../../features/git/domain/error";
import { errnoText } from "../errno-text";

import {
  type AnyStreamHandler,
  type AnyStreamProcedure,
  type CallContext,
  log,
  MAX_PRECANCELED_REQUESTS,
  type PendingStream,
  PRECANCELED_REQUEST_TTL_MS,
  pendingCallControllers,
  pendingStreamControllers,
  preCanceledRequests,
  type StreamEventPayload,
} from "./router-state";

export function callBugDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const detail = error.stack ?? error.message;
  const errno = errnoText(error);
  return errno ? detail.replace(error.message, errno) : detail;
}

export function reportCallBug(
  procedure: string,
  correlationId: string,
  detail: string,
): IpcErrResult {
  log.error(`ipc:call — ${procedure}: ${redactLogSecrets(detail)}`, { correlationId });
  return ipcErr("bug", "An unexpected error occurred", { category: "bug", correlationId });
}

interface SenderLifetime {
  readonly cleanup: Set<() => void>;
  readonly destroyed: () => void;
}

const senderLifetimes = new WeakMap<WebContents, SenderLifetime>();

export function trackSender(sender: WebContents | undefined, abandon: () => void): () => void {
  if (!sender?.once) return () => {};
  if (sender.isDestroyed()) {
    abandon();
    return () => {};
  }

  let lifetime = senderLifetimes.get(sender);
  if (!lifetime) {
    const cleanup = new Set<() => void>();
    const destroyed = () => {
      senderLifetimes.delete(sender);
      const callbacks = [...cleanup];
      cleanup.clear();
      for (const cancel of callbacks) cancel();
    };
    lifetime = { cleanup, destroyed };
    senderLifetimes.set(sender, lifetime);
    sender.once("destroyed", destroyed);
  }
  const { cleanup, destroyed } = lifetime;
  cleanup.add(abandon);
  return () => {
    if (!cleanup.delete(abandon) || cleanup.size > 0) return;
    sender.removeListener("destroyed", destroyed);
    senderLifetimes.delete(sender);
  };
}

function senderId(event: { sender?: { id?: number } }): string {
  return typeof event.sender?.id === "number" ? String(event.sender.id) : "unknown";
}

export function requestKey(event: { sender?: { id?: number } }, requestId: string): string {
  return `${senderId(event)}:${requestId}`;
}

export function rememberPreCanceledRequest(key: string): void {
  if (preCanceledRequests.has(key)) preCanceledRequests.reject(key, new Error("replaced"));
  else if (preCanceledRequests.size >= MAX_PRECANCELED_REQUESTS) {
    preCanceledRequests.rejectOldest(new Error("pre-cancellation limit reached"));
  }
  preCanceledRequests.register({ key, timeoutMs: PRECANCELED_REQUEST_TTL_MS }).catch(() => {});
}

function consumePreCanceledRequest(key: string): boolean {
  return preCanceledRequests.resolve(key, undefined);
}

export function createCallContext(
  event: import("electron").IpcMainInvokeEvent,
  suppliedId: unknown,
  correlationId: string,
  keepOnRendererClose: boolean,
): { release?: () => void; ctx: CallContext } {
  const sender = event.sender;
  const requestId =
    typeof suppliedId === "string" && suppliedId.length > 0 ? suppliedId : crypto.randomUUID();
  const key = requestKey(event, requestId);
  const controller = new AbortController();
  pendingCallControllers.set(key, controller);
  const remove = () => {
    if (pendingCallControllers.get(key) === controller) pendingCallControllers.delete(key);
  };
  const releaseSender = trackSender(sender, () => {
    remove();
    if (!keepOnRendererClose) controller.abort();
  });
  if (consumePreCanceledRequest(key)) controller.abort();
  return {
    release: () => {
      remove();
      releaseSender();
    },
    ctx: { requestId, signal: controller.signal, correlationId, sender },
  };
}

export function getStreamDescriptor(
  channelName: string,
  method: string,
): AnyStreamProcedure | undefined {
  const contract = ipcContract as Record<string, { stream?: Record<string, AnyStreamProcedure> }>;
  return contract[channelName]?.stream?.[method];
}

function parseOrInvalidInput<T extends z.ZodType>(
  schema: T,
  value: unknown,
  prefix: string,
): z.infer<T> | IpcErrResult<"invalid-args"> {
  const parsed = schema.safeParse(value, validationErrorOptions);
  if (!parsed.success) {
    return ipcErr("invalid-args", `${prefix}: ${validationErrorMessage(parsed.error)}`, {
      category: "invalid-input" as const,
    });
  }
  return parsed.data as z.infer<T>;
}

function validateStreamValue<T extends z.ZodType>(
  schema: T,
  value: unknown,
  label: "args" | "progress" | "result",
): z.infer<T> | IpcErrResult<"invalid-args"> {
  return parseOrInvalidInput(schema, value, `ipc:streamStart — invalid ${label}`);
}

export async function runStream(
  key: string,
  pendingStream: PendingStream,
  descriptor: AnyStreamProcedure,
  handler: AnyStreamHandler,
  args: unknown,
): Promise<void> {
  try {
    if (shouldStopStream(key, pendingStream)) return;
    const validatedArgs = validateStreamValue(descriptor.args, args, "args");
    if (isIpcErrResult(validatedArgs)) {
      sendStreamAppError(pendingStream, validatedArgs.message, "invalid-input");
      return;
    }
    if (shouldStopStream(key, pendingStream)) return;
    const generator = await handler(validatedArgs, { signal: pendingStream.controller.signal });
    pendingStream.generator = generator;
    if (shouldStopStream(key, pendingStream)) return;
    while (true) {
      const iterResult = await generator.next();
      if (shouldStopStream(key, pendingStream)) return;
      if (iterResult.done) {
        pendingStream.generatorDone = true;
        const validated = validateStreamValue(descriptor.result, iterResult.value, "result");
        if (isIpcErrResult(validated)) {
          if (!shouldStopStream(key, pendingStream))
            sendStreamAppError(pendingStream, validated.message, "invalid-input");
          return;
        }
        if (!shouldStopStream(key, pendingStream)) {
          sendStreamEvent(pendingStream, {
            streamId: pendingStream.streamId,
            kind: "complete",
            data: validated,
          });
        }
        return;
      }
      const validated = validateStreamValue(descriptor.progress, iterResult.value, "progress");
      if (isIpcErrResult(validated)) {
        if (!shouldStopStream(key, pendingStream))
          sendStreamAppError(pendingStream, validated.message, "invalid-input");
        return;
      }
      if (!shouldStopStream(key, pendingStream)) {
        sendStreamEvent(pendingStream, {
          streamId: pendingStream.streamId,
          kind: "progress",
          data: validated,
        });
      }
    }
  } catch (error) {
    if (!pendingStream.errorSent) {
      const streamError =
        pendingStream.controller.signal.aborted && pendingStream.cancelMode !== "handler"
          ? createAbortError()
          : error;
      sendStreamError(pendingStream, streamError);
    }
  } finally {
    await cleanupStream(key, pendingStream);
  }
}

export function detachStream(key: string, pendingStream: PendingStream): void {
  pendingStream.closed = true;
  if (pendingStreamControllers.get(key) === pendingStream) pendingStreamControllers.delete(key);
  pendingStream.releaseSender?.();
}

export async function closeStreamGenerator(pendingStream: PendingStream): Promise<void> {
  if (!pendingStream.generator || pendingStream.generatorDone) return;
  pendingStream.generatorDone = true;
  await pendingStream.generator.return(undefined).catch(() => {});
}

async function cleanupStream(key: string, pendingStream: PendingStream): Promise<void> {
  detachStream(key, pendingStream);
  await closeStreamGenerator(pendingStream);
}

function shouldStopStream(key: string, pendingStream: PendingStream): boolean {
  return (
    pendingStream.closed ||
    (pendingStream.controller.signal.aborted && pendingStream.cancelMode !== "handler") ||
    pendingStreamControllers.get(key) !== pendingStream
  );
}

export function cancelStream(key: string, pendingStream: PendingStream): void {
  pendingStream.controller.abort();
  if (pendingStream.cancelMode === "handler") return;
  sendStreamError(pendingStream, createAbortError());
  detachStream(key, pendingStream);
  void closeStreamGenerator(pendingStream);
}

function sendStreamEvent(pendingStream: PendingStream, payload: StreamEventPayload): void {
  if (!pendingStream.sender.isDestroyed()) pendingStream.sender.send("ipc:streamEvent", payload);
}

function sendStreamError(pendingStream: PendingStream, error: unknown): void {
  if (pendingStream.errorSent) return;
  pendingStream.errorSent = true;
  sendStreamEvent(pendingStream, {
    streamId: pendingStream.streamId,
    kind: "error",
    data: errorToAppError(error),
  });
}

function sendStreamAppError(
  pendingStream: PendingStream,
  message: string,
  category: AppError["category"],
): void {
  if (pendingStream.errorSent) return;
  pendingStream.errorSent = true;
  sendStreamEvent(pendingStream, {
    streamId: pendingStream.streamId,
    kind: "error",
    data: { category, message },
  });
}

function errorToAppError(error: unknown): AppError {
  if (error instanceof GitError) {
    const gitPayload: IpcGitErrorPayload = {
      [IPC_GIT_ERROR_MARK]: true,
      kind: error.kind,
      stderr: error.stderr,
      argv: error.argv,
      hint: error.hint,
    };
    return {
      category: "failed",
      domain: "git",
      code: error.kind,
      message: error.message,
      ...{ _gitCause: gitPayload },
    } as AppError & { _gitCause: IpcGitErrorPayload };
  }
  if (error instanceof Error) {
    const category: AppError["category"] = error.name === "AbortError" ? "cancelled" : "failed";
    return { category, message: error.message };
  }
  if (typeof error === "string") return { category: "failed", message: error };
  return { category: "bug", message: "Unknown stream error" };
}
