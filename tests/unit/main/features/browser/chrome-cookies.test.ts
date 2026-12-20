import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createCipheriv, createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  chromeCookieKey,
  decryptChromeCookie,
  KeychainRefusedError,
  readChromeCookies,
  readChromeSafeStorage,
} from "../../../../../src/main/features/browser/chrome-cookies";
import type { OpenHistoryDb } from "../../../../../src/main/features/browser/chrome-import";

const open: OpenHistoryDb = (file) => new Database(file, { readonly: true });
const KEY = chromeCookieKey("test-secret");
const NOW = Date.UTC(2024, 0, 1);
const chromeMicros = (ms: number) => (ms + 11_644_473_600_000) * 1000;

function seal(value: string, host: string, withHostHash: boolean, key: Buffer = KEY): Buffer {
  const plain = withHostHash
    ? Buffer.concat([createHash("sha256").update(host).digest(), Buffer.from(value)])
    : Buffer.from(value);
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  return Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()]);
}

let root: string;
let profile: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-cookies-"));
  profile = path.join(root, "Default");
  fs.mkdirSync(profile);
});

afterEach(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch (error) {
    if (process.platform !== "win32") throw error;
  }
});

function writeCookies(): void {
  const db = new Database(path.join(profile, "Cookies"));
  db.exec(
    "CREATE TABLE cookies(host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, has_expires INTEGER, samesite INTEGER)",
  );
  const add = db.prepare("INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const later = chromeMicros(NOW + 86_400_000);
  add.run(".example.com", "", "sid", "", seal("abc", ".example.com", true), "/", later, 1, 1, 1, 1);
  add.run(
    "app.example.com",
    "",
    "old",
    "",
    seal("xyz", "app.example.com", false),
    "/a",
    0,
    0,
    0,
    0,
    -1,
  );
  add.run("plain.example.com", "", "p", "open", Buffer.alloc(0), "/", later, 1, 0, 1, 0);
  add.run(
    ".gone.example.com",
    "",
    "late",
    "",
    seal("x", ".gone.example.com", true),
    "/",
    chromeMicros(NOW - 1),
    1,
    0,
    1,
    1,
  );
  add.run(
    ".part.example.com",
    "https://top.example.com",
    "chips",
    "",
    seal("x", ".part.example.com", true),
    "/",
    later,
    1,
    0,
    1,
    0,
  );
  add.run(
    ".other.example.com",
    "",
    "wrong",
    "",
    seal("x", ".other.example.com", true, chromeCookieKey("another")),
    "/",
    later,
    1,
    0,
    1,
    1,
  );
  db.close();
}

describe("chrome cookie values", () => {
  test("open with the key made from the keychain secret, with or without the site hash in front", () => {
    expect(decryptChromeCookie(seal("abc", ".example.com", true), KEY, ".example.com")).toBe("abc");
    expect(decryptChromeCookie(seal("abc", ".example.com", false), KEY, ".example.com")).toBe(
      "abc",
    );
  });

  test("do not open with another key or in another form", () => {
    const other = chromeCookieKey("another");
    expect(
      decryptChromeCookie(seal("abc", "a.example.com", true), other, "a.example.com"),
    ).not.toBe("abc");
    expect(decryptChromeCookie(Buffer.from("v11whatever"), KEY, "a.example.com")).toBeNull();
    expect(decryptChromeCookie(Buffer.alloc(0), KEY, "a.example.com")).toBeNull();
  });
});

describe("chrome cookies", () => {
  test("come out as cookies to set, without expired, partitioned or unreadable ones", () => {
    writeCookies();
    const scratch = path.join(root, "scratch");
    const found = readChromeCookies(profile, scratch, open, KEY, NOW);
    expect(found.map((cookie) => cookie.name).sort()).toEqual(["old", "p", "sid"]);
    expect(found.find((cookie) => cookie.name === "sid")).toEqual({
      url: "https://example.com/",
      name: "sid",
      value: "abc",
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      expirationDate: (NOW + 86_400_000) / 1000,
      domain: ".example.com",
    });
    expect(found.find((cookie) => cookie.name === "old")).toEqual({
      url: "http://app.example.com/a",
      name: "old",
      value: "xyz",
      path: "/a",
      secure: false,
      httpOnly: false,
      sameSite: "unspecified",
    });
    expect(found.find((cookie) => cookie.name === "p")?.value).toBe("open");
    if (process.platform !== "win32") expect(fs.readdirSync(scratch)).toEqual([]);
  });

  test("are none for a profile without a cookie file", () => {
    expect(readChromeCookies(profile, path.join(root, "scratch"), open, KEY, NOW)).toEqual([]);
  });
});

describe("chrome safe storage secret", () => {
  test("is asked of the keychain, and a refusal is told apart", async () => {
    const calls: string[][] = [];
    const answer = (stdout: string, error: Error | null) =>
      ((
        file: string,
        args: string[],
        _options: unknown,
        done: (e: Error | null, out: string) => void,
      ) => {
        calls.push([file, ...args]);
        done(error, stdout);
      }) as never;
    expect(await readChromeSafeStorage({}, answer("secret\n", null))).toBe("secret");
    expect(calls[0]).toEqual([
      "/usr/bin/security",
      "find-generic-password",
      "-w",
      "-s",
      "Chrome Safe Storage",
      "-a",
      "Chrome",
    ]);
    await expect(readChromeSafeStorage({}, answer("", new Error("denied")))).rejects.toBeInstanceOf(
      KeychainRefusedError,
    );
  });

  test("a test folder may bring its own secret", async () => {
    const env = { NEXUS_CHROME_DATA_DIR: "/elsewhere", NEXUS_CHROME_SAFE_STORAGE: "given" };
    expect(await readChromeSafeStorage(env)).toBe("given");
  });
});
