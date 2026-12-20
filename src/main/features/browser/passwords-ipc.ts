import path from "node:path";
import { isPrivateBrowserPartition } from "../../../shared/browser/partition";
import { loginOrigin, type TabLogins } from "../../../shared/browser/passwords";
import { profileIdOf } from "../../../shared/browser/profiles";
import { ipcContract } from "../../../shared/ipc/contract";
import { ipcErr, ipcOk } from "../../../shared/ipc/result";
import { broadcast, register, validateArgs } from "../../infra/ipc-router/index";
import { KeychainLockedError } from "../remote/sealed-file";
import { chromeCookieKey, KeychainRefusedError, readChromeSafeStorage } from "./chrome-cookies";
import {
  chromeDataDir,
  chromeProfileDir,
  listChromeProfiles,
  type OpenHistoryDb,
} from "./chrome-import";
import { chromeLoginFiles, readChromeLogins } from "./chrome-passwords";
import { fillLoginForm, HAS_LOGIN_FORM, READ_LOGIN_FORM } from "./page-login-form";
import type { PasswordVault } from "./password-vault";

const c = ipcContract.browserPasswords.call;

export interface LoginPage {
  readonly partition: string;
  readonly url: string;
  run(script: string): Promise<unknown>;
}

export interface BrowserPasswordsDeps {
  readonly vault: PasswordVault;
  readonly unlocked: () => boolean;
  readonly unlock: () => Promise<boolean>;
  readonly page: (tabId: string) => LoginPage | null;
  readonly userData: string;
  readonly open: OpenHistoryDb;
  readonly platform?: NodeJS.Platform;
  readonly dataDir?: () => string | null;
  readonly safeStorage?: () => Promise<string>;
}

export function loginProfile(partition: string): string | null {
  if (isPrivateBrowserPartition(partition) || !partition.startsWith("persist:")) return null;
  return profileIdOf(partition) ?? "";
}

function place(page: LoginPage | null): { profile: string; origin: string } | null {
  if (!page) return null;
  const profile = loginProfile(page.partition);
  const origin = loginOrigin(page.url);
  return profile === null || origin === null ? null : { profile, origin };
}

export async function tabLogins(
  deps: Pick<BrowserPasswordsDeps, "vault" | "unlocked">,
  page: LoginPage | null,
): Promise<TabLogins> {
  const at = place(page);
  if (!page || !at || !deps.vault.available) return { form: false, locked: false, logins: [] };
  const form = (await page.run(HAS_LOGIN_FORM).catch(() => false)) === true;
  if (!deps.unlocked()) return { form, locked: true, logins: [] };
  return { form, locked: false, logins: await deps.vault.forOrigin(at.profile, at.origin) };
}

export async function fillTab(
  vault: PasswordVault,
  page: LoginPage | null,
  id: string,
): Promise<boolean> {
  const at = place(page);
  if (!page || !at) return false;
  const login = await vault.secret(id);
  if (!login || login.profile !== at.profile || login.origin !== at.origin) return false;
  return (await page.run(fillLoginForm(login.username, login.password))) === true;
}

export async function saveFromTab(vault: PasswordVault, page: LoginPage | null): Promise<boolean> {
  const at = place(page);
  if (!page || !at) return false;
  const found = await page.run(READ_LOGIN_FORM).catch(() => null);
  if (!found || typeof found !== "object") return false;
  const { username, password } = found as { username?: unknown; password?: unknown };
  if (typeof password !== "string" || typeof username !== "string") return false;
  return vault.save(at.profile, { origin: at.origin, username, password });
}

function refused(error: unknown) {
  if (error instanceof KeychainLockedError || error instanceof KeychainRefusedError) {
    return ipcErr("permission-denied", "Keychain access was not allowed");
  }
  return ipcErr("internal", error instanceof Error ? error.message : String(error));
}

export function registerBrowserPasswordsChannel(deps: BrowserPasswordsDeps): void {
  const { vault } = deps;
  const dataDir = deps.dataDir ?? (() => chromeDataDir());
  const scratch = path.join(deps.userData, "scratch");
  const importable = (deps.platform ?? process.platform) === "darwin";
  const profileDir = (profile: string): string | null => {
    const dir = dataDir();
    if (!dir || !listChromeProfiles(dir).some((known) => known.id === profile)) return null;
    return chromeProfileDir(dir, profile);
  };
  const changed = () => broadcast("browserPasswords", "changed", {});

  register("browserPasswords", {
    call: {
      available: () => ipcOk(vault.available),
      chromeAvailable: () => ipcOk(importable && vault.available),
      unlock: async () => {
        const open = await deps.unlock();
        if (open) changed();
        return ipcOk(open);
      },
      list: async () => {
        if (!vault.available) return ipcOk({ locked: false, logins: [] });
        if (!deps.unlocked()) return ipcOk({ locked: true, logins: [] });
        try {
          return ipcOk({ locked: false, logins: await vault.list() });
        } catch (error) {
          return refused(error);
        }
      },
      forTab: async (args: unknown) => {
        const { tabId } = validateArgs(c.forTab.args, args);
        try {
          return ipcOk(await tabLogins(deps, deps.page(tabId)));
        } catch (error) {
          return refused(error);
        }
      },
      fill: async (args: unknown) => {
        const { tabId, id } = validateArgs(c.fill.args, args);
        try {
          return ipcOk(await fillTab(vault, deps.page(tabId), id));
        } catch (error) {
          return refused(error);
        }
      },
      saveFromTab: async (args: unknown) => {
        const { tabId } = validateArgs(c.saveFromTab.args, args);
        try {
          const saved = await saveFromTab(vault, deps.page(tabId));
          if (saved) changed();
          return ipcOk(saved);
        } catch (error) {
          return refused(error);
        }
      },
      remove: async (args: unknown) => {
        const { id } = validateArgs(c.remove.args, args);
        try {
          if (await vault.remove(id)) changed();
          return ipcOk(undefined);
        } catch (error) {
          return refused(error);
        }
      },
      importChrome: async (args: unknown) => {
        const { profile, into } = validateArgs(c.importChrome.args, args);
        const dir = importable && vault.available ? profileDir(profile) : null;
        if (!dir || chromeLoginFiles(dir).length === 0) {
          return ipcErr("not-found", "Chrome passwords were not found");
        }
        try {
          const secret = await (deps.safeStorage ?? readChromeSafeStorage)();
          const drafts = readChromeLogins(dir, scratch, deps.open, chromeCookieKey(secret));
          const logins = await vault.saveMany(into ?? "", drafts);
          if (logins > 0) changed();
          return ipcOk({ logins });
        } catch (error) {
          return refused(error);
        }
      },
    },
    listen: {
      changed: {},
    },
  });
}
