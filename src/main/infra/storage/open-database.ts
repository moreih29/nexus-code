import fs from "node:fs";
import type { SqliteDb } from "./migrations";

export type DbFactory = (dbPath: string) => SqliteDb;

export function isCorruptDatabase(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && /^SQLITE_(CORRUPT|NOTADB)/.test(code)) return true;
  return /file is not a database|disk image is malformed/i.test(error.message);
}

export function setDatabaseAside(dbPath: string, now = Date.now()): string {
  const aside = `${dbPath}.corrupt-${now}`;
  fs.renameSync(dbPath, aside);
  for (const suffix of ["-wal", "-shm"]) {
    if (fs.existsSync(dbPath + suffix)) fs.renameSync(dbPath + suffix, aside + suffix);
  }
  return aside;
}

export function openPrepared<T>(
  dbPath: string,
  create: DbFactory,
  prepare: (db: SqliteDb) => T,
): T {
  const db = create(dbPath);
  try {
    return prepare(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openOrReplaceCorrupt<T>(
  dbPath: string,
  create: DbFactory,
  prepare: (db: SqliteDb) => T,
): { opened: T; aside: string | null } {
  try {
    return { opened: openPrepared(dbPath, create, prepare), aside: null };
  } catch (error) {
    if (!isCorruptDatabase(error)) throw error;
    const aside = setDatabaseAside(dbPath);
    return { opened: openPrepared(dbPath, create, prepare), aside };
  }
}
