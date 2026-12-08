import type { AccountKeyState, RemoteAccountState } from "../../../shared/remote/account";
import { fromBase64Url, newAccountKey } from "./account-key";
import { AccountKeysDevices } from "./account-keys-devices";

import { authHeader, KeyError, mustBeLongEnough } from "./account-keys-support";
import { ServerError } from "./errors";

export class AccountKeys extends AccountKeysDevices {
  state(): AccountKeyState {
    return this.current;
  }

  key(): { kid: number; key: Uint8Array } | null {
    const account = this.deps.account.state();
    if (
      this.current.status !== "unlocked" ||
      !this.held ||
      account.status !== "signed-in" ||
      account.user.id !== this.held.userId
    )
      return null;
    return { kid: this.held.kid, key: fromBase64Url(this.held.key) };
  }

  async restore(): Promise<void> {
    this.held = await this.deps.store.load();
    await this.accountChanged(this.deps.account.state()).catch(() => {});
  }

  accountChanged(account: RemoteAccountState): Promise<AccountKeyState> {
    return this.run(async () => {
      if (account.status !== "signed-in") {
        if (account.status === "signed-out") {
          this.forget();
          this.set({ status: "signed-out" });
        }
        return this.current;
      }
      if (this.held && this.held.userId !== account.user.id) this.forget();
      return this.check();
    });
  }

  refresh(): Promise<AccountKeyState> {
    return this.run(() => this.check());
  }

  create(password: string): Promise<AccountKeyState> {
    return this.run(async () => {
      const userId = this.userId();
      mustBeLongEnough(password);
      const key = await newAccountKey();
      const kid = 1;
      const { bundle, proof } = await this.lock(key, kid, password, userId);
      await this.put(bundle, null, proof);
      await this.hold(userId, kid, key);
      return this.check();
    });
  }

  unlock(password: string): Promise<AccountKeyState> {
    return this.run(async () => {
      const userId = this.userId();
      const found = await this.fetch();
      if (!found || this.older(found)) throw await this.conflict();
      const { key } = await this.open(found.bundle, password, userId);
      await this.hold(userId, found.bundle.kid, key);
      return this.check();
    });
  }

  adopt(kid: number, key: Uint8Array): Promise<AccountKeyState> {
    return this.run(async () => {
      const userId = this.userId();
      if (this.held && this.held.kid > kid) throw new KeyError("conflict");
      await this.hold(userId, kid, key);
      return this.check();
    });
  }

  changePassword(currentPassword: string, nextPassword: string): Promise<AccountKeyState> {
    return this.run(async () => {
      const userId = this.userId();
      mustBeLongEnough(nextPassword);
      const found = await this.fetch();
      if (!found || this.older(found)) throw await this.conflict();
      const opened = await this.open(found.bundle, currentPassword, userId);
      const { bundle, proof } = await this.lock(opened.key, found.bundle.kid, nextPassword, userId);
      await this.put(bundle, found.version, proof, opened.proof);
      await this.hold(userId, found.bundle.kid, opened.key);
      return this.check();
    });
  }

  reset(nextPassword: string): Promise<AccountKeyState> {
    return this.run(async () => {
      const userId = this.userId();
      mustBeLongEnough(nextPassword);
      const found = await this.fetch();
      const kid = Math.max(found?.bundle.kid ?? 0, this.held?.kid ?? 0) + 1;
      const key = await newAccountKey();
      const { bundle, proof } = await this.lock(key, kid, nextPassword, userId);
      if (found) {
        try {
          await this.deps.account.request("POST", "/account/key-reset", {
            bundle,
            verifier: proof.verifier,
          });
        } catch (error) {
          if (error instanceof ServerError && error.status === 409) {
            throw new KeyError("reset-pending");
          }
          throw error;
        }
        return this.check();
      }
      await this.put(bundle, null, proof);
      await this.hold(userId, kid, key);
      return this.check();
    });
  }

  cancelReset(password: string): Promise<AccountKeyState> {
    return this.run(async () => {
      const userId = this.userId();
      const found = await this.fetch();
      if (!found) throw await this.conflict();
      const { proof } = await this.open(found.bundle, password, userId);
      await this.withProof(() =>
        this.deps.account.request("DELETE", "/account/key-reset", undefined, authHeader(proof)),
      );
      return this.check();
    });
  }

  proofHeaders(password: string): Promise<Record<string, string> | null> {
    return this.run(async () => {
      const userId = this.userId();
      const found = await this.fetch();
      if (!found) return null;
      const { proof } = await this.open(found.bundle, password, userId);
      return authHeader(proof);
    });
  }
}
