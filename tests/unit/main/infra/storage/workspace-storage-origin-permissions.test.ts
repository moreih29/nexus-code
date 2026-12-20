import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyWorkspaceMigrations } from "../../../../../src/main/infra/storage/workspace-migrations";
import { WorkspaceStorage } from "../../../../../src/main/infra/storage/workspace-storage";
import { closeTestDatabases, openTestDatabase } from "../../../../helpers/test-database";

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "nexus-origin-perm-test-"));
}

function bunSqliteFactory(dbPath: string): Database {
  return openTestDatabase(dbPath);
}

describe("WorkspaceStorage.getOriginPermission / setOriginPermission — round-trip", () => {
  let tmpDir: string;
  let storage: WorkspaceStorage;
  const id = "00000000-0000-0000-0000-000000000050";

  beforeEach(() => {
    tmpDir = makeTmpDir();
    storage = new WorkspaceStorage(tmpDir, bunSqliteFactory);
    storage.openForWorkspace(id);
  });

  afterEach(() => {
    storage.closeForWorkspace(id);
    closeTestDatabases();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("overwrites a prior decision on second set", () => {
    storage.setOriginPermission(id, "https://example.com", "media", "allow");
    storage.setOriginPermission(id, "https://example.com", "media", "block");
    const result = storage.getOriginPermission(id, "https://example.com", "media");
    expect(result).toBe("block");
  });

  it("different permissions for the same origin are stored independently", () => {
    storage.setOriginPermission(id, "https://example.com", "geolocation", "allow");
    storage.setOriginPermission(id, "https://example.com", "notifications", "block");
    expect(storage.getOriginPermission(id, "https://example.com", "geolocation")).toBe("allow");
    expect(storage.getOriginPermission(id, "https://example.com", "notifications")).toBe("block");
  });

  it("different origins for the same permission are stored independently", () => {
    storage.setOriginPermission(id, "https://a.com", "media", "allow");
    storage.setOriginPermission(id, "https://b.com", "media", "block");
    expect(storage.getOriginPermission(id, "https://a.com", "media")).toBe("allow");
    expect(storage.getOriginPermission(id, "https://b.com", "media")).toBe("block");
  });
});

describe("WorkspaceStorage.clearOrigin", () => {
  let tmpDir: string;
  let storage: WorkspaceStorage;
  const id = "00000000-0000-0000-0000-000000000053";

  beforeEach(() => {
    tmpDir = makeTmpDir();
    storage = new WorkspaceStorage(tmpDir, bunSqliteFactory);
    storage.openForWorkspace(id);
  });

  afterEach(() => {
    storage.closeForWorkspace(id);
    closeTestDatabases();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("clearOrigin removes all rows for the given origin", () => {
    storage.setOriginPermission(id, "https://example.com", "geolocation", "allow");
    storage.setOriginPermission(id, "https://example.com", "notifications", "block");
    storage.setOriginPermission(id, "https://other.com", "media", "allow");

    storage.clearOrigin(id, "https://example.com");

    expect(storage.getOriginPermission(id, "https://example.com", "geolocation")).toBeNull();
    expect(storage.getOriginPermission(id, "https://example.com", "notifications")).toBeNull();
    expect(storage.getOriginPermission(id, "https://other.com", "media")).toBe("allow");
  });
});

describe("WorkspaceStorage origin permissions per browser profile", () => {
  let tmpDir: string;
  let storage: WorkspaceStorage;
  const id = "00000000-0000-0000-0000-000000000052";
  const site = "https://example.com";

  beforeEach(() => {
    tmpDir = makeTmpDir();
    storage = new WorkspaceStorage(tmpDir, bunSqliteFactory);
    storage.openForWorkspace(id);
  });

  afterEach(() => {
    storage.closeForWorkspace(id);
    closeTestDatabases();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("keeps a decision made in one profile out of the others", () => {
    storage.setOriginPermission(id, site, "media", "allow", "work0001");
    expect(storage.getOriginPermission(id, site, "media")).toBeNull();
    expect(storage.getOriginPermission(id, site, "media", "work0001")).toBe("allow");
    storage.setOriginPermission(id, site, "media", "block");
    expect(storage.getOriginPermission(id, site, "media", "work0001")).toBe("allow");
    expect(storage.listOriginPermissions(id)).toEqual([
      { origin: site, permission: "media", decision: "allow", profile: "work0001" },
      { origin: site, permission: "media", decision: "block", profile: "" },
    ]);
  });

  it("drops the decisions of profiles that no longer exist", () => {
    storage.setOriginPermission(id, site, "media", "allow", "work0001");
    storage.setOriginPermission(id, site, "media", "allow", "gone0001");
    storage.setOriginPermission(id, site, "media", "block");
    storage.keepProfilePermissions(id, ["work0001"]);
    expect(storage.listOriginPermissions(id).map((row) => row.profile)).toEqual(["work0001", ""]);
    storage.keepProfilePermissions(id, []);
    expect(storage.listOriginPermissions(id).map((row) => row.profile)).toEqual([""]);
  });

  it("deletes one profile's decisions and leaves the rest", () => {
    storage.setOriginPermission(id, site, "media", "allow", "work0001");
    storage.setOriginPermission(id, site, "geolocation", "block", "work0001");
    storage.setOriginPermission(id, site, "media", "allow");
    storage.deleteOriginPermission(id, site, "media", "work0001");
    expect(storage.getOriginPermission(id, site, "media", "work0001")).toBeNull();
    storage.deleteProfilePermissions(id, "work0001");
    expect(storage.listOriginPermissions(id)).toEqual([
      { origin: site, permission: "media", decision: "allow", profile: "" },
    ]);
  });
});

describe("origin permissions migration to profiles", () => {
  it("keeps decisions saved before profiles as the default profile's", () => {
    const tmpDir = makeTmpDir();
    const db = openTestDatabase(path.join(tmpDir, "old.db"));
    db.exec(`
      CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO _meta (key, value) VALUES ('schemaVersion', '7');
      CREATE TABLE origin_permissions (
        origin      TEXT    NOT NULL,
        permission  TEXT    NOT NULL,
        decision    TEXT    NOT NULL CHECK(decision IN ('allow','block')),
        updated_at  INTEGER NOT NULL,
        PRIMARY KEY (origin, permission)
      );
      INSERT INTO origin_permissions VALUES ('https://example.com', 'media', 'allow', 5);
    `);
    applyWorkspaceMigrations(db as unknown as Parameters<typeof applyWorkspaceMigrations>[0]);
    expect(
      db
        .prepare("SELECT origin, permission, decision, updated_at, profile FROM origin_permissions")
        .all(),
    ).toEqual([
      {
        origin: "https://example.com",
        permission: "media",
        decision: "allow",
        updated_at: 5,
        profile: "",
      },
    ]);
    closeTestDatabases();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
