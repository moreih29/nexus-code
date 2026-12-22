import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GlobalStorage } from "../../../../../src/main/infra/storage/global-storage";
import {
  applyMigrations,
  MIGRATIONS,
  runMigrations,
  type SqliteDb,
} from "../../../../../src/main/infra/storage/migrations";
import { openOrReplaceCorrupt } from "../../../../../src/main/infra/storage/open-database";
import {
  applyWorkspaceMigrations,
  WORKSPACE_DB_MIGRATIONS,
} from "../../../../../src/main/infra/storage/workspace-migrations";
import { WorkspaceStorage } from "../../../../../src/main/infra/storage/workspace-storage";
import type { WorkspaceMeta } from "../../../../../src/shared/types/workspace";

mock.module("electron", () => ({ app: {}, dialog: {} }));
const { restoreWorkspaceList } = await import("../../../../../src/main/startup/storage");

const open = (file: string) => new Database(file) as unknown as SqliteDb;
const memory = () => open(":memory:");
const version = (db: SqliteDb) =>
  (db.prepare("SELECT value FROM _meta WHERE key = 'schemaVersion'").get() as { value: string })
    .value;
const quiet = { error: () => {}, warn: () => {} };

let base: string;
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-storage-recovery-"));
});
afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const files = (id: string) =>
  fs.readdirSync(path.join(base, id)).filter((name) => name.includes("corrupt"));

describe("a workspace database that does not open", () => {
  test("one unreadable file is set aside, and every workspace opens", () => {
    fs.mkdirSync(path.join(base, "broken"));
    const broken = path.join(base, "broken", "state.db");
    fs.writeFileSync(broken, "not a database");
    const opened: string[] = [];
    const storage = new WorkspaceStorage(base, (file) => {
      opened.push(file);
      const db = memory();
      if (fs.existsSync(file)) {
        db.exec = () => {
          throw new Error("file is not a database");
        };
      }
      return db;
    });
    storage.openForWorkspace("broken");
    storage.openForWorkspace("fine");
    storage.setOriginPermission("broken", "https://example.com", "camera", "allow");
    expect(storage.getOriginPermission("broken", "https://example.com", "camera")).toBe("allow");
    expect(storage.isOpen("fine")).toBe(true);
    expect(files("broken")).toHaveLength(1);
    expect(opened).toEqual([broken, broken, path.join(base, "fine", "state.db")]);
  });

  test("a full disk keeps the file and works from memory", () => {
    fs.mkdirSync(path.join(base, "full"));
    fs.writeFileSync(path.join(base, "full", "state.db"), "kept");
    const storage = new WorkspaceStorage(base, (file) => {
      if (file !== ":memory:") throw new Error("unable to open database file");
      return memory();
    });
    storage.openForWorkspace("full");
    storage.setExpandedPaths("full", ["src"]);
    expect(storage.getExpandedPaths("full")).toEqual(["src"]);
    expect(fs.readFileSync(path.join(base, "full", "state.db"), "utf8")).toBe("kept");
    expect(files("full")).toEqual([]);
  });
});

test("only a corrupt file is replaced", () => {
  const file = path.join(base, "state.db");
  fs.writeFileSync(file, "");
  const locked = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
  expect(() =>
    openOrReplaceCorrupt(file, memory, () => {
      throw locked;
    }),
  ).toThrow("locked");
  expect(fs.readdirSync(base)).toEqual(["state.db"]);
});

describe("migrations", () => {
  test("one that stops halfway leaves neither its change nor its version", () => {
    const db = memory();
    applyMigrations(db);
    const before = version(db);
    const next = Number(before) + 1;
    expect(() =>
      runMigrations(
        db,
        [
          {
            version: next,
            up: (inner) => {
              inner.exec("CREATE TABLE half (id TEXT)");
              throw new Error("stopped");
            },
          },
        ],
        0,
      ),
    ).toThrow("stopped");
    expect(version(db)).toBe(before);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").all()).toEqual([]);
  });

  test("a database left with a change but the old version opens", () => {
    const db = memory();
    applyMigrations(db);
    const latest = String(MIGRATIONS.at(-1)?.version);
    db.exec("UPDATE _meta SET value = '8' WHERE key = 'schemaVersion'");
    applyMigrations(db);
    expect(version(db)).toBe(latest);
  });

  test.each(["copied", "dropped"])("permissions left halfway (%s) are kept", (stage) => {
    const db = memory();
    db.exec("CREATE TABLE _meta (key TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL)");
    runMigrations(db, WORKSPACE_DB_MIGRATIONS.slice(0, 7), 1);
    db.exec("INSERT INTO origin_permissions VALUES ('https://example.com', 'camera', 'allow', 1)");
    db.exec(`
      CREATE TABLE origin_permissions_by_profile (
        origin TEXT NOT NULL, permission TEXT NOT NULL, decision TEXT NOT NULL,
        updated_at INTEGER NOT NULL, profile TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (profile, origin, permission)
      );
      INSERT INTO origin_permissions_by_profile (origin, permission, decision, updated_at)
        SELECT origin, permission, decision, updated_at FROM origin_permissions;
    `);
    if (stage === "dropped") db.exec("DROP TABLE origin_permissions");
    applyWorkspaceMigrations(db);
    expect(db.prepare("SELECT origin, decision, profile FROM origin_permissions").all()).toEqual([
      { origin: "https://example.com", decision: "allow", profile: "" },
    ]);
  });
});

test("a lost workspace list is put back from the saved state and the folders still there", () => {
  const meta = (id: string, rootPath = `/w/${id}`): WorkspaceMeta => ({
    id,
    name: `name of ${id}`,
    location: { kind: "local", rootPath },
    rootPath,
    color: "auto",
    pinned: false,
    lastOpenedAt: "2026-01-01T00:00:00.000Z",
    tabs: [],
    sortOrder: 0,
    pinnedSortOrder: 0,
  });
  const known = crypto.randomUUID();
  const removed = crypto.randomUUID();
  const [neverOpened, sameFolder] = [crypto.randomUUID(), crypto.randomUUID()].sort();
  const folder = path.join(base, "repo");
  fs.mkdirSync(folder);
  for (const saved of [
    meta(known),
    meta(removed),
    meta(neverOpened, folder),
    meta(sameFolder, folder),
  ]) {
    fs.mkdirSync(path.join(base, saved.id));
    fs.writeFileSync(path.join(base, saved.id, "workspace.json"), JSON.stringify(saved));
  }
  const storage = new GlobalStorage(memory());
  restoreWorkspaceList(quiet, storage, base, {
    layoutByWorkspace: { [known]: {} as never, [crypto.randomUUID()]: {} as never },
    lastActiveWorkspaceId: known,
  });
  const listed = storage.listWorkspaces();
  expect(listed).toHaveLength(2);
  expect(listed.find(({ id }) => id === known)?.name).toBe(`name of ${known}`);
  expect(listed.find(({ id }) => id !== known)?.rootPath).toBe(folder);
});
