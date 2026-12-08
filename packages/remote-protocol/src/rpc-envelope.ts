import { z } from "zod";
import { IntegerSchema } from "./validation.js";

export const RpcIdSchema = z.union([IntegerSchema, z.string()]);

export const RpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: RpcIdSchema,
  method: z.string(),
  params: z.unknown().optional(),
});
export type RpcRequest = z.infer<typeof RpcRequestSchema>;

export const RpcErrorSchema = z.object({
  code: IntegerSchema,
  message: z.string(),
  data: z.unknown().optional(),
});
export type RpcError = z.infer<typeof RpcErrorSchema>;

export const RpcResponseSchema = z.union([
  z.object({ jsonrpc: z.literal("2.0"), id: RpcIdSchema, error: RpcErrorSchema }),
  z.object({ jsonrpc: z.literal("2.0"), id: RpcIdSchema, result: z.unknown().optional() }),
]);
export type RpcResponse = z.infer<typeof RpcResponseSchema>;

export const RpcNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string(),
  params: z.unknown().optional(),
});
export type RpcNotification = z.infer<typeof RpcNotificationSchema>;

export const RpcMessageSchema = z.union([
  RpcRequestSchema,
  RpcResponseSchema,
  RpcNotificationSchema,
]);
export type RpcMessage = z.infer<typeof RpcMessageSchema>;

export const RpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  NotFound: 1001,
  Forbidden: 1002,
  Unavailable: 1003,
  GrantExpired: 1004,
} as const;

export function readableList<T extends z.ZodType>(item: T, max = Number.POSITIVE_INFINITY) {
  return z.array(z.unknown()).transform((items) => {
    const read: z.output<T>[] = [];
    for (const value of items) {
      if (read.length >= max) break;
      const one = item.safeParse(value);
      if (one.success) read.push(one.data);
    }
    return read;
  });
}
