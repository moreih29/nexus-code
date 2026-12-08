import type { z } from "zod";

export interface CallProcedure<A extends z.ZodType, R extends z.ZodType> {
  args: A;
  result: R;
}

export interface ListenProcedure<A extends z.ZodType> {
  args: A;
}

export interface StreamProcedure<A extends z.ZodType, P extends z.ZodType, R extends z.ZodType> {
  args: A;
  progress: P;
  result: R;
  cancelMode?: "router" | "handler";
}

export type ChannelDefinition = {
  call: Record<string, CallProcedure<z.ZodType, z.ZodType>>;
  listen: Record<string, ListenProcedure<z.ZodType>>;
  stream?: Record<string, StreamProcedure<z.ZodType, z.ZodType, z.ZodType>>;
};

export function call<A extends z.ZodType, R extends z.ZodType>(
  args: A,
  result: R,
): CallProcedure<A, R> {
  return { args, result };
}

export function listen<A extends z.ZodType>(args: A): ListenProcedure<A> {
  return { args };
}

export function stream<A extends z.ZodType, P extends z.ZodType, R extends z.ZodType>(
  args: A,
  progress: P,
  result: R,
  options: { cancelMode?: "router" | "handler" } = {},
): StreamProcedure<A, P, R> {
  return { args, progress, result, ...options };
}

export type InferArgs<T> =
  T extends StreamProcedure<infer A, z.ZodType, z.ZodType>
    ? z.infer<A>
    : T extends CallProcedure<infer A, z.ZodType>
      ? z.infer<A>
      : T extends ListenProcedure<infer A>
        ? z.infer<A>
        : never;

export type InferReturn<T> =
  T extends StreamProcedure<z.ZodType, z.ZodType, z.ZodType>
    ? never
    : T extends CallProcedure<z.ZodType, infer R>
      ? z.infer<R>
      : never;

export type InferProgress<T> =
  T extends StreamProcedure<z.ZodType, infer P, z.ZodType> ? z.infer<P> : never;

export type InferComplete<T> =
  T extends StreamProcedure<z.ZodType, z.ZodType, infer R> ? z.infer<R> : never;
