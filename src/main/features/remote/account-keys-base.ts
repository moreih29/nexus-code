import {
  ACCOUNT_AUTH_ERROR,
  type DeviceKey,
  type KeyBundle,
  type KeyBundleResponse,
  KeyBundleResponseSchema,
  KeyEnvelopesResponseSchema,
} from "../../../../packages/remote-protocol/src";
import type { AccountKeyState } from "../../../shared/remote/account";
import {
  fromBase64Url,
  KdfTooHeavyError,
  lockAccountKey,
  type PasswordProof,
  toBase64Url,
  unlockAccountKey,
  WrongPasswordError,
} from "./account-key";
import {
  type AccountKeyStatePending,
  type AccountKeysDeps,
  authHeader,
  BUNDLE_PATH,
  KeyError,
  keyErrorOf,
  log,
  type SavedKey,
  type ServerSide,
} from "./account-keys-support";
import { certOf, type DeviceKeyPair, newDeviceKeyPair, openEnvelope } from "./device-key";
import { ServerError } from "./errors";

export abstract class AccountKeysBase {
  protected held: SavedKey | null = null;

  protected server: ServerSide | null = null;

  protected current: AccountKeyState = { status: "signed-out" };

  protected queue: Promise<unknown> = Promise.resolve();

  constructor(protected readonly deps: AccountKeysDeps) {}

  protected extras(): { pendingReset?: AccountKeyStatePending } {
    const server = this.server;
    if (!server) return {};
    const self = this.deps.account.state();
    const selfId = self.status === "signed-in" ? self.device.id : undefined;
    return {
      ...(server.pendingReset
        ? {
            pendingReset: {
              ...server.pendingReset,
              ...(server.pendingReset.deviceId === selfId ? { self: true } : {}),
            },
          }
        : {}),
    };
  }

  protected async takeEnvelopes(): Promise<void> {
    const held = this.held;
    if (!held?.device) return;
    const { envelopes } = KeyEnvelopesResponseSchema.parse(
      await this.deps.account.request("GET", "/devices/current/key-envelopes"),
    );
    let current = { kid: held.kid, key: fromBase64Url(held.key) };
    for (const envelope of [...envelopes].sort((a, b) => a.kid - b.kid)) {
      if (envelope.kid <= current.kid) continue;
      const key = await openEnvelope({
        userId: held.userId,
        envelope,
        self: { id: this.deviceId(), secretKey: held.device.secretKey },
        held: current,
      });
      if (!key) {
        log.warn(`an envelope of key version ${envelope.kid} did not open`);
        break;
      }
      current = { kid: envelope.kid, key };
    }
    if (current.kid > held.kid) await this.hold(held.userId, current.kid, current.key, current.kid);
  }

  protected async syncDeviceKey(): Promise<void> {
    const held = this.held;
    if (!held || held.registered === held.kid) return;
    const pair = await this.devicePair();
    await this.register({
      publicKey: pair.publicKey,
      kid: held.kid,
      cert: certOf(fromBase64Url(held.key), {
        userId: held.userId,
        deviceId: this.deviceId(),
        publicKey: pair.publicKey,
        kid: held.kid,
      }),
    });
  }

  protected async register(key: DeviceKey): Promise<void> {
    try {
      await this.deps.account.request("PUT", "/devices/current/key", key);
    } catch (error) {
      if (!(error instanceof ServerError && error.status === 409)) throw error;
    }
    if (this.held) {
      this.held = { ...this.held, registered: key.kid };
      await this.deps.store.save(this.held);
    }
  }

  protected async devicePair(): Promise<DeviceKeyPair> {
    if (!this.held) throw new KeyError("conflict");
    if (this.held.device) return this.held.device;
    const pair = await newDeviceKeyPair();
    this.held = { ...this.held, device: pair };
    await this.deps.store.save(this.held);
    return pair;
  }

  protected older(found: KeyBundleResponse): boolean {
    return this.held !== null && found.bundle.kid < this.held.kid;
  }

  protected async fetch(): Promise<KeyBundleResponse | null> {
    try {
      const found = KeyBundleResponseSchema.parse(
        await this.deps.account.request("GET", BUNDLE_PATH),
      );
      this.server = { kid: found.bundle.kid, pendingReset: found.pendingReset ?? null };
      return found;
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) {
        this.server = null;
        return null;
      }
      throw error;
    }
  }

  protected async put(
    bundle: KeyBundle,
    expected: number | null,
    fresh: PasswordProof,
    proof?: PasswordProof,
  ): Promise<void> {
    try {
      await this.withProof(() =>
        this.deps.account.request(
          "PUT",
          BUNDLE_PATH,
          { bundle, expected, verifier: fresh.verifier },
          proof ? authHeader(proof) : undefined,
        ),
      );
    } catch (error) {
      if (
        error instanceof ServerError &&
        (error.status === 409 || error.code === "kid_downgrade")
      ) {
        throw await this.conflict();
      }
      throw error;
    }
  }

  protected async withProof<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (
        error instanceof ServerError &&
        error.status === 403 &&
        error.code === ACCOUNT_AUTH_ERROR
      ) {
        throw new KeyError("account-auth");
      }
      throw error;
    }
  }

  protected async conflict(): Promise<KeyError> {
    await this.check();
    return new KeyError("conflict");
  }

  protected lock(key: Uint8Array, kid: number, password: string, userId: string) {
    return lockAccountKey({ key, kid, password, userId, kdf: this.deps.kdf });
  }

  protected async open(bundle: KeyBundle, password: string, userId: string) {
    try {
      return await unlockAccountKey(bundle, password, userId);
    } catch (error) {
      if (error instanceof WrongPasswordError) throw new KeyError("wrong-password");
      if (error instanceof KdfTooHeavyError) {
        log.warn(`${error.message}`);
        throw new KeyError("too-heavy");
      }
      throw error;
    }
  }

  protected async hold(
    userId: string,
    kid: number,
    key: Uint8Array,
    registered?: number,
  ): Promise<void> {
    const same = this.held?.userId === userId ? this.held : null;
    const known = registered ?? (same?.kid === kid ? same.registered : undefined);
    this.held = {
      userId,
      kid,
      key: toBase64Url(key),
      ...(same?.device ? { device: same.device } : {}),
      ...(known !== undefined ? { registered: known } : {}),
    };
    await this.deps.store.save(this.held);
    this.set({ status: "unlocked", kid, ...this.extras() });
  }

  protected forget(): void {
    this.held = null;
    this.server = null;
    this.deps.store.clear();
  }

  protected userId(): string {
    const account = this.deps.account.state();
    if (account.status !== "signed-in") throw new KeyError("signed-out");
    return account.user.id;
  }

  protected deviceId(): string {
    const account = this.deps.account.state();
    if (account.status !== "signed-in") throw new KeyError("signed-out");
    return account.device.id;
  }

  protected set(next: AccountKeyState): void {
    if (JSON.stringify(next) === JSON.stringify(this.current)) return;
    this.current = next;
    this.deps.onChange?.(next);
  }

  protected now(): number {
    return (this.deps.now ?? Date.now)();
  }

  protected run<T>(flow: () => Promise<T>): Promise<T> {
    const next = this.queue.then(flow).catch((error: unknown) => {
      throw error instanceof KeyError ? error : keyErrorOf(error, this.now(), error);
    });
    this.queue = next.catch(() => {});
    return next;
  }

  protected abstract check(): Promise<AccountKeyState>;
}
