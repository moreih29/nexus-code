import { execFile } from "node:child_process";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CookiesSetDetails } from "electron";
import { chromeTime, type OpenHistoryDb, readChromeDb } from "./chrome-import";

const KEY_SALT = "saltysalt";
const KEY_ROUNDS = 1003;
const KEY_BYTES = 16;
const BLOCK_IV = Buffer.alloc(16, 0x20);
const VERSION_TAG = "v10";
const HOST_HASH_BYTES = 32;
const COOKIE_ROWS = 20_000;
const SAME_SITE = ["no_restriction", "lax", "strict"] as const;

export class KeychainRefusedError extends Error {}

export function readChromeSafeStorage(
  env: NodeJS.ProcessEnv = process.env,
  run: typeof execFile = execFile,
): Promise<string> {
  if (env.NEXUS_CHROME_DATA_DIR && env.NEXUS_CHROME_SAFE_STORAGE) {
    return Promise.resolve(env.NEXUS_CHROME_SAFE_STORAGE);
  }
  return new Promise((resolve, reject) => {
    run(
      "/usr/bin/security",
      ["find-generic-password", "-w", "-s", "Chrome Safe Storage", "-a", "Chrome"],
      { encoding: "utf8" },
      (error, stdout) => {
        const secret = String(stdout).trim();
        if (error || !secret) reject(new KeychainRefusedError("keychain item was not read"));
        else resolve(secret);
      },
    );
  });
}

export function chromeCookieKey(secret: string): Buffer {
  return pbkdf2Sync(secret, KEY_SALT, KEY_ROUNDS, KEY_BYTES, "sha1");
}

export function decryptChromeCookie(sealed: Buffer, key: Buffer, host: string): string | null {
  if (sealed.length <= VERSION_TAG.length) return null;
  if (sealed.subarray(0, VERSION_TAG.length).toString("latin1") !== VERSION_TAG) return null;
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, BLOCK_IV);
    const plain = Buffer.concat([
      decipher.update(sealed.subarray(VERSION_TAG.length)),
      decipher.final(),
    ]);
    const hostHash = createHash("sha256").update(host).digest();
    const value = plain.subarray(0, HOST_HASH_BYTES).equals(hostHash)
      ? plain.subarray(HOST_HASH_BYTES)
      : plain;
    return value.toString("utf8");
  } catch {
    return null;
  }
}

interface CookieRow {
  host_key?: unknown;
  name?: unknown;
  value?: unknown;
  encrypted_value?: unknown;
  path?: unknown;
  expires_utc?: unknown;
  is_secure?: unknown;
  is_httponly?: unknown;
  has_expires?: unknown;
  samesite?: unknown;
  top_frame_site_key?: unknown;
}

export function chromeCookiesFile(profileDir: string): string | null {
  for (const file of [
    path.join(profileDir, "Cookies"),
    path.join(profileDir, "Network", "Cookies"),
  ]) {
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function cookieDetails(row: CookieRow, key: Buffer, now: number): CookiesSetDetails | null {
  if (typeof row.host_key !== "string" || typeof row.name !== "string") return null;
  if (typeof row.top_frame_site_key === "string" && row.top_frame_site_key) return null;
  const host = row.host_key.replace(/^\./, "");
  if (!host || !/^[a-z0-9.-]+$/i.test(host)) return null;
  const sealed =
    row.encrypted_value instanceof Uint8Array ? Buffer.from(row.encrypted_value) : Buffer.alloc(0);
  const value =
    sealed.length > 0
      ? decryptChromeCookie(sealed, key, row.host_key)
      : typeof row.value === "string"
        ? row.value
        : null;
  if (value === null) return null;
  const expires = Number(row.has_expires) === 1 ? chromeTime(row.expires_utc) : 0;
  if (expires > 0 && expires <= now) return null;
  const secure = Number(row.is_secure) === 1;
  const cookiePath = typeof row.path === "string" && row.path.startsWith("/") ? row.path : "/";
  return {
    url: `${secure ? "https" : "http"}://${host}${cookiePath}`,
    name: row.name,
    value,
    path: cookiePath,
    secure,
    httpOnly: Number(row.is_httponly) === 1,
    sameSite: SAME_SITE[Number(row.samesite)] ?? "unspecified",
    ...(expires > 0 ? { expirationDate: expires / 1000 } : {}),
    ...(row.host_key.startsWith(".") ? { domain: row.host_key } : {}),
  };
}

export function readChromeCookies(
  profileDir: string,
  scratchDir: string,
  open: OpenHistoryDb,
  key: Buffer,
  now: number = Date.now(),
): CookiesSetDetails[] {
  const source = chromeCookiesFile(profileDir);
  if (!source) return [];
  return readChromeDb(source, "cookies", scratchDir, open, (db) => {
    const rows = db.prepare("SELECT * FROM cookies LIMIT ?").all(COOKIE_ROWS) as CookieRow[];
    const found: CookiesSetDetails[] = [];
    for (const row of rows) {
      const details = cookieDetails(row, key, now);
      if (details) found.push(details);
    }
    return found;
  });
}
