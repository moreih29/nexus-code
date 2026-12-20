import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createCipheriv } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromeCookieKey } from "../../../../../src/main/features/browser/chrome-cookies";
import type { OpenHistoryDb } from "../../../../../src/main/features/browser/chrome-import";
import {
  chromeLoginFiles,
  readChromeLogins,
} from "../../../../../src/main/features/browser/chrome-passwords";

const open: OpenHistoryDb = (file) => new Database(file, { readonly: true });
const KEY = chromeCookieKey("test-secret");

function seal(value: string, key: Buffer = KEY): Buffer {
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  return Buffer.concat([Buffer.from("v10"), cipher.update(Buffer.from(value)), cipher.final()]);
}

let root: string;
let profile: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-passwords-"));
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

function writeLogins(name: string, rows: [string, string, Buffer, number][]): void {
  const db = new Database(path.join(profile, name));
  db.exec(
    "CREATE TABLE logins(origin_url TEXT, username_value TEXT, password_value BLOB, blacklisted_by_user INTEGER)",
  );
  const add = db.prepare("INSERT INTO logins VALUES (?, ?, ?, ?)");
  for (const row of rows) add.run(...row);
  db.close();
}

test("reads the saved logins of both Chrome stores", () => {
  writeLogins("Login Data", [
    ["https://example.com/login", "hong", seal("secret"), 0],
    ["https://never.example.com/", "", Buffer.alloc(0), 1],
    ["android://hash@com.example/", "app", seal("x"), 0],
    ["https://other.example.com/", "wrong-key", seal("y", chromeCookieKey("other")), 0],
  ]);
  writeLogins("Login Data For Account", [["http://localhost:3000/", "", seal("local"), 0]]);
  expect(chromeLoginFiles(profile)).toHaveLength(2);
  const scratch = path.join(root, "scratch");
  expect(readChromeLogins(profile, scratch, open, KEY)).toEqual([
    { origin: "https://example.com", username: "hong", password: "secret" },
    { origin: "http://localhost:3000", username: "", password: "local" },
  ]);
});

test("finds nothing in a profile without saved logins", () => {
  expect(chromeLoginFiles(profile)).toEqual([]);
  expect(readChromeLogins(profile, path.join(root, "scratch"), open, KEY)).toEqual([]);
});
