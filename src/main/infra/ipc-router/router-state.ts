import type { WebContents } from "electron";
import type { z } from "zod";
import type { AppError } from "../../../shared/error/app-error";
import type {
  InferArgs,
  InferComplete,
  InferProgress,
  ipcContract,
  StreamProcedure,
} from "../../../shared/ipc/contract";
import { PendingRequestMap } from "../../../shared/ipc/pending-request-map";
import { createLogger } from "../../../shared/log/main";

export const log = createLogger("main");

export interface CallContext {
  requestId?: string;
  signal?: AbortSignal;
  correlationId?: string;
  sender?: WebContents;
}

export interface StreamContext {
  signal: AbortSignal;
}

type CallHandlers = Record<
  string,
  (args: unknown, ctx?: CallContext) => Promise<unknown> | unknown
>;
type ListenHandlers = Record<string, unknown>;
type StreamGenerator<TProgress = unknown, TComplete = unknown> = AsyncGenerator<
  TProgress,
  TComplete,
  unknown
>;
type StreamHandler<TArgs = unknown, TProgress = unknown, TComplete = unknown> = {
  handle(
    args: TArgs,
    ctx: StreamContext,
  ): StreamGenerator<TProgress, TComplete> | Promise<StreamGenerator<TProgress, TComplete>>;
}["handle"];
export type AnyStreamHandler = StreamHandler;
type StreamHandlers = Record<string, AnyStreamHandler>;
export type AnyStreamProcedure = StreamProcedure<z.ZodType, z.ZodType, z.ZodType>;
type IpcContract = typeof ipcContract;
type ContractChannelName = keyof IpcContract & string;
type ContractStreamProcedures<C extends ContractChannelName> = IpcContract[C] extends {
  stream: infer Procedures;
}
  ? Procedures
  : never;
type RegisteredStreamHandlers<C extends ContractChannelName> = [
  ContractStreamProcedures<C>,
] extends [never]
  ? StreamHandlers
  : {
      [M in keyof ContractStreamProcedures<C> & string]: StreamHandler<
        InferArgs<ContractStreamProcedures<C>[M]>,
        InferProgress<ContractStreamProcedures<C>[M]>,
        InferComplete<ContractStreamProcedures<C>[M]>
      >;
    };
export type StreamEventPayload =
  | { streamId: string; kind: "progress"; data: unknown }
  | { streamId: string; kind: "complete"; data: unknown }
  | { streamId: string; kind: "error"; data: AppError };

export interface PendingStream {
  controller: AbortController;
  cancelMode: "router" | "handler";
  sender: import("electron").WebContents;
  streamId: string;
  generator?: StreamGenerator;
  closed: boolean;
  errorSent: boolean;
  generatorDone: boolean;
  releaseSender?: () => void;
}

export interface ChannelDef {
  call: CallHandlers;
  listen: ListenHandlers;
  stream?: StreamHandlers;
  keepOnRendererClose?: readonly string[];
}

interface RegisteredChannelDef<C extends ContractChannelName> {
  call: CallHandlers;
  listen: ListenHandlers;
  stream?: RegisteredStreamHandlers<C>;
  keepOnRendererClose?: readonly string[];
}

export type RegisterChannelDef<C extends string> = C extends ContractChannelName
  ? RegisteredChannelDef<C>
  : ChannelDef;

export class IpcValidationError extends Error {
  readonly kind = "invalid-args" as const;
  readonly category = "invalid-input" as const;

  constructor(message: string) {
    super(message);
    this.name = "IpcValidationError";
  }
}

export const channels = new Map<string, ChannelDef>();
export const pendingCallControllers = new Map<string, AbortController>();
export const pendingStreamControllers = new Map<string, PendingStream>();
export const preCanceledRequests = new PendingRequestMap<string, void>();
export const PRECANCELED_REQUEST_TTL_MS = 30_000;
export const MAX_PRECANCELED_REQUESTS = 1024;
