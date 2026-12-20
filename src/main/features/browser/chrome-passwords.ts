import fs from "node:fs";
import path from "node:path";
import { loginOrigin } from "../../../shared/browser/passwords";
import { decryptChromeCookie } from "./chrome-cookies";
import { type OpenHistoryDb, readChromeDb } from "./chrome-import";
import type { LoginDraft } from "./password-vault";

const LOGIN_ROWS = 5000;
const LOGIN_FILES = ["Login Data", "Login Data For Account"];

export function chromeLoginFiles(profileDir: string): string[] {
  return LOGIN_FILES.map((name) => path.join(profileDir, name)).filter((file) =>
    fs.existsSync(file),
  );
}

export function readChromeLogins(
  profileDir: string,
  scratchDir: string,
  open: OpenHistoryDb,
  key: Buffer,
): LoginDraft[] {
  const found: LoginDraft[] = [];
  for (const source of chromeLoginFiles(profileDir)) {
    const rows = readChromeDb(source, "logins", scratchDir, open, (db) =>
      db
        .prepare(
          `SELECT origin_url, username_value, password_value FROM logins
           WHERE blacklisted_by_user = 0 LIMIT ?`,
        )
        .all(LOGIN_ROWS),
    ) as { origin_url: unknown; username_value: unknown; password_value: unknown }[];
    for (const row of rows) {
      if (typeof row.origin_url !== "string" || !(row.password_value instanceof Uint8Array)) {
        continue;
      }
      const origin = loginOrigin(row.origin_url);
      const password = decryptChromeCookie(Buffer.from(row.password_value), key, "");
      if (!origin || !password) continue;
      found.push({
        origin,
        username: typeof row.username_value === "string" ? row.username_value : "",
        password,
      });
    }
  }
  return found;
}
