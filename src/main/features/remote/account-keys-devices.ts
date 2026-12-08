import type {
  DeviceKey,
  KeyBundleResponse,
  KeyEnvelope,
  KeyRotation,
} from "../../../../packages/remote-protocol/src";
import type { AccountKeyState } from "../../../shared/remote/account";
import { shortId } from "../../../shared/util/short-id";
import { newAccountKey, toBase64Url } from "./account-key";
import { AccountKeysBase } from "./account-keys-base";
import { authHeader, KeyError, KeyedDevicesSchema, keyErrorOf, log } from "./account-keys-support";
import { certChecks, certOf, sealEnvelope } from "./device-key";
import { ServerError } from "./errors";

export abstract class AccountKeysDevices extends AccountKeysBase {
  removeDevices(
    ids: readonly string[],
    password?: string,
    options: { readonly keepKey?: boolean } = {},
  ): Promise<AccountKeyState> {
    return this.run(async () => {
      const self = this.deviceId();
      const others = ids.filter((id) => id !== self);
      const found = await this.fetch();
      const resetter = found?.pendingReset?.deviceId;
      if (!found || (password === undefined && others.every((id) => id === resetter))) {
        const holder =
          found && resetter && others.length > 0 && !options.keepKey
            ? await this.mayHoldKey(resetter)
            : false;
        if (holder) {
          throw new KeyError("needs-password");
        }
        for (const id of others) await this.deleteDevice(id);
        return this.check();
      }
      if (password === undefined) throw new KeyError("wrong-password");
      if (this.older(found)) throw await this.conflict();
      await this.rotate(found, others, password);
      return this.check();
    });
  }

  protected async mayHoldKey(deviceId: string): Promise<boolean> {
    const devices = KeyedDevicesSchema.parse(
      await this.deps.account.request("GET", "/devices"),
    ).devices;
    return Boolean(devices.find((device) => device.id === deviceId)?.key);
  }

  protected async rotate(
    found: KeyBundleResponse,
    remove: readonly string[],
    password: string,
  ): Promise<void> {
    const userId = this.userId();
    const self = this.deviceId();
    const k = found.bundle.kid;
    const opened = await this.open(found.bundle, password, userId);
    if (!this.held || this.held.kid !== k || this.held.key !== toBase64Url(opened.key)) {
      await this.hold(userId, k, opened.key);
    }
    const pair = await this.devicePair();
    const selfKey: DeviceKey = {
      publicKey: pair.publicKey,
      kid: k,
      cert: certOf(opened.key, { userId, deviceId: self, publicKey: pair.publicKey, kid: k }),
    };
    if (this.held?.registered !== k) await this.register(selfKey);
    const devices = KeyedDevicesSchema.parse(
      await this.deps.account.request("GET", "/devices"),
    ).devices;
    const next = await newAccountKey();
    const locked = await this.lock(next, k + 1, password, userId);
    const certFor = (deviceId: string, publicKey: string) => ({
      deviceId,
      publicKey,
      kid: k + 1,
      cert: certOf(next, { userId, deviceId, publicKey, kid: k + 1 }),
    });
    const envelopes: { deviceId: string; envelope: KeyEnvelope }[] = [];
    const certs = [certFor(self, pair.publicKey)];
    for (const device of devices) {
      if (device.id === self || remove.includes(device.id)) continue;
      if (!device.key || device.key.kid !== k) continue;
      if (!certChecks(opened.key, userId, device.id, device.key)) {
        log.warn(`device ${shortId(device.id)}'s key does not check; the key was not rotated`);
        throw new KeyError("device-key");
      }
      envelopes.push({
        deviceId: device.id,
        envelope: await sealEnvelope({
          userId,
          key: next,
          kid: k + 1,
          from: { id: self, secretKey: pair.secretKey, key: selfKey },
          to: { id: device.id, publicKey: device.key.publicKey },
        }),
      });
      certs.push(certFor(device.id, device.key.publicKey));
    }
    const rotation: KeyRotation = {
      bundle: locked.bundle,
      expected: found.version,
      verifier: locked.proof.verifier,
      removeDeviceIds: [...remove],
      envelopes,
      certs,
    };
    try {
      await this.withProof(() =>
        this.deps.account.request(
          "POST",
          "/account/key-rotation",
          rotation,
          authHeader(opened.proof),
        ),
      );
    } catch (error) {
      if (error instanceof ServerError && error.status === 409) throw await this.conflict();
      throw error;
    }
    await this.hold(userId, k + 1, next, k + 1);
  }

  protected async deleteDevice(id: string, headers?: Record<string, string>): Promise<void> {
    await this.deps.account.request(
      "DELETE",
      `/devices/${encodeURIComponent(id)}`,
      undefined,
      headers,
    );
  }

  protected async check(): Promise<AccountKeyState> {
    if (this.deps.account.state().status !== "signed-in") {
      this.set({ status: "signed-out" });
      return this.current;
    }
    if (this.held) this.set({ status: "unlocked", kid: this.held.kid, ...this.extras() });
    else this.set({ status: "checking" });
    try {
      const found = await this.fetch();
      if (found && this.held && found.bundle.kid > this.held.kid) {
        await this.takeEnvelopes().catch((error: unknown) =>
          log.warn(`Could not open the new account key envelope: ${String(error)}`),
        );
      }
      if (!found) this.set({ status: "missing" });
      else if (this.held?.kid === found.bundle.kid) {
        this.set({ status: "unlocked", kid: found.bundle.kid, ...this.extras() });
        await this.syncDeviceKey().catch((error: unknown) =>
          log.warn(`Could not register this device key: ${String(error)}`),
        );
      } else if (this.held && this.older(found)) {
        log.warn(
          `the server's account key (version ${found.bundle.kid}) is older than this device's (${this.held.kid}); kept this one`,
        );
        this.set({ status: "unlocked", kid: this.held.kid, ...this.extras() });
      } else this.set({ status: "locked", kid: found.bundle.kid, ...this.extras() });
    } catch (error) {
      const failure = keyErrorOf(error, this.now());
      if (failure.failure === "signed-out") this.set({ status: "signed-out" });
      else if (!this.held)
        this.set({
          status: "unavailable",
          ...(failure.retryAt ? { retryAt: failure.retryAt } : {}),
        });
    }
    return this.current;
  }
}
