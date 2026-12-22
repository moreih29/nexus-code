import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SqliteDb } from "../../../../../src/main/infra/storage/migrations";
import { WorkspaceStorage } from "../../../../../src/main/infra/storage/workspace-storage";

test("a removed workspace's storage goes with it, and no other's", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-storage-remove-"));
  const closed: string[] = [];
  const storage = new WorkspaceStorage(base, (file) => {
    fs.writeFileSync(file, "");
    const db = new Database(":memory:") as unknown as SqliteDb;
    const close = db.close.bind(db);
    db.close = () => {
      closed.push(path.basename(path.dirname(file)));
      close();
    };
    return db;
  });
  storage.openForWorkspace("a");
  storage.openForWorkspace("b");
  await storage.removeForWorkspace("a");
  expect(closed).toEqual(["a"]);
  expect(fs.readdirSync(base)).toEqual(["b"]);
  expect(storage.isOpen("a")).toBe(false);
  storage.closeForWorkspace("b");
});
