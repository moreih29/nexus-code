import { z } from "zod";
import {
  ACCOUNT_AUTH_HEADER,
  Base64UrlSchema,
  DeviceKeySchema,
} from "../../../../packages/remote-protocol/src";
import {
  IntegerSchema,
  PositiveIntegerSchema,
} from "../../../../packages/remote-protocol/src/validation";
import { createLogger } from "../../../shared/log/main";
import type {
  AccountKeyState,
  KeyFailure,
  RemoteAccountState,
} from "../../../shared/remote/account";
import { type PasswordProof, passwordLongEnough } from "./account-key";
import { ServerError, SignedOutError, UnreachableError } from "./errors";
import type { Kept } from "./sealed-file";

export const log = createLogger("remote-account-keys");

export const BUNDLE_PATH = "/account/key-bundle";

export const SavedKeySchema = z.object({
  userId: z.string(),
  kid: PositiveIntegerSchema,
  key: Base64UrlSchema,
  device: z.object({ secretKey: Base64UrlSchema, publicKey: Base64UrlSchema }).optional(),
  registered: IntegerSchema.optional(),
});
export type SavedKey = z.infer<typeof SavedKeySchema>;

export class KeyError extends Error {
  constructor(
    readonly failure: KeyFailure,
    readonly retryAt?: number,
  ) {
    super(`the account key: ${failure}`);
  }
}

export interface AccountKeysDeps {
  readonly account: {
    state(): RemoteAccountState;
    request(
      method: string,
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ): Promise<unknown>;
  };
  readonly store: Kept<SavedKey>;
  onChange?(state: AccountKeyState): void;
  readonly kdf?: { ops: number; mem: number };
  readonly now?: () => number;
}

export const KeyedDevicesSchema = z.object({
  devices: z.array(z.looseObject({ id: z.string(), key: DeviceKeySchema.nullable().optional() })),
});

export interface ServerSide {
  readonly kid: number;
  readonly pendingReset: { appliesAt: number; deviceId: string } | null;
}

export type AccountKeyStatePending = { appliesAt: number; deviceId: string; self?: true };

export function authHeader(proof: PasswordProof): Record<string, string> {
  return { [ACCOUNT_AUTH_HEADER]: proof.authKey };
}

export function mustBeLongEnough(password: string): void {
  if (!passwordLongEnough(password)) throw new KeyError("too-short");
}

export function keyErrorOf(error: unknown, now: number, rethrow?: unknown): KeyError {
  if (error instanceof KeyError) return error;
  if (error instanceof SignedOutError) return new KeyError("signed-out");
  if (error instanceof ServerError && error.status === 400 && error.code === "weak_kdf") {
    return new KeyError("weak-kdf");
  }
  if (error instanceof ServerError && error.status === 429) {
    return new KeyError("unavailable", now + (error.retryAfter ?? 60) * 1000);
  }
  if ((error instanceof ServerError && error.status >= 500) || error instanceof UnreachableError) {
    return new KeyError("unavailable");
  }
  if (rethrow !== undefined) throw rethrow;
  return new KeyError("unavailable");
}
