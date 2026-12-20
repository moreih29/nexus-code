import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  loginOrigin,
  SAVED_LOGIN_PASSWORD_MAX,
  SAVED_LOGIN_USERNAME_MAX,
  SAVED_LOGINS_MAX,
  type SavedLogin,
} from "../../../shared/browser/passwords";
import { type Kept, KeychainLockedError } from "../remote/sealed-file";

const StoredLoginSchema = z.object({
  id: z.string(),
  profile: z.string(),
  origin: z.string(),
  username: z.string(),
  password: z.string(),
});
type StoredLogin = z.infer<typeof StoredLoginSchema>;

export const PasswordFileSchema = z.object({
  version: z.literal(1),
  logins: z.array(StoredLoginSchema),
});
export type PasswordFile = z.infer<typeof PasswordFileSchema>;

export interface LoginDraft {
  readonly origin: string;
  readonly username: string;
  readonly password: string;
}

export interface VaultGate {
  isOpen(): boolean;
  unlock(): Promise<boolean>;
}

function shown(login: StoredLogin): SavedLogin {
  return { id: login.id, profile: login.profile, origin: login.origin, username: login.username };
}

function keepable(draft: LoginDraft): boolean {
  return (
    loginOrigin(draft.origin) === draft.origin &&
    draft.password.length > 0 &&
    draft.password.length <= SAVED_LOGIN_PASSWORD_MAX &&
    draft.username.length <= SAVED_LOGIN_USERNAME_MAX
  );
}

export class PasswordVault {
  private logins: StoredLogin[] | null = null;
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: Kept<PasswordFile> | null,
    private readonly gate: VaultGate,
  ) {}

  get available(): boolean {
    return this.file !== null;
  }

  private async all(): Promise<StoredLogin[]> {
    if (this.logins) return this.logins;
    if (!this.file) return [];
    if (!this.gate.isOpen() && !(await this.gate.unlock())) throw new KeychainLockedError();
    this.logins = (await this.file.load())?.logins ?? [];
    return this.logins;
  }

  private run<T>(task: (logins: StoredLogin[]) => T | Promise<T>): Promise<T> {
    const next = this.last.then(
      async () => task(await this.all()),
      async () => task(await this.all()),
    );
    this.last = next.catch(() => {});
    return next;
  }

  private async keep(logins: StoredLogin[]): Promise<void> {
    this.logins = logins;
    if (logins.length > 0) await this.file?.save({ version: 1, logins });
    else this.file?.clear();
  }

  list(): Promise<SavedLogin[]> {
    return this.run((logins) => logins.map(shown));
  }

  forOrigin(profile: string, origin: string): Promise<SavedLogin[]> {
    return this.run((logins) =>
      logins.filter((login) => login.profile === profile && login.origin === origin).map(shown),
    );
  }

  secret(id: string): Promise<(SavedLogin & { password: string }) | null> {
    return this.run((logins) => logins.find((login) => login.id === id) ?? null);
  }

  save(profile: string, draft: LoginDraft): Promise<boolean> {
    return this.saveMany(profile, [draft]).then((saved) => saved > 0);
  }

  saveMany(profile: string, drafts: readonly LoginDraft[]): Promise<number> {
    return this.run(async (logins) => {
      if (!this.file) return 0;
      const next = [...logins];
      let saved = 0;
      for (const draft of drafts) {
        if (!keepable(draft)) continue;
        const at = next.findIndex(
          (login) =>
            login.profile === profile &&
            login.origin === draft.origin &&
            login.username === draft.username,
        );
        if (at === -1 && next.length >= SAVED_LOGINS_MAX) continue;
        const login = { id: next[at]?.id ?? randomUUID(), profile, ...draft };
        if (at === -1) next.push(login);
        else next[at] = login;
        saved++;
      }
      if (saved > 0) await this.keep(next);
      return saved;
    });
  }

  remove(id: string): Promise<boolean> {
    return this.removeWhere((login) => login.id === id);
  }

  removeProfile(profile: string): Promise<boolean> {
    return this.removeWhere((login) => login.profile === profile);
  }

  keepProfiles(profiles: readonly string[]): Promise<boolean> {
    return this.removeWhere((login) => login.profile !== "" && !profiles.includes(login.profile));
  }

  private removeWhere(gone: (login: StoredLogin) => boolean): Promise<boolean> {
    return this.run(async (logins) => {
      const next = logins.filter((login) => !gone(login));
      if (next.length === logins.length) return false;
      await this.keep(next);
      return true;
    });
  }
}
