import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SqliteDb } from "../../../../../src/main/infra/storage/migrations";
import { WorkspaceStorage } from "../../../../../src/main/infra/storage/workspace-storage";

test("a removed workspace's storage goes with it, and no other's", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-storage-remove-"));
  const storage = new WorkspaceStorage(
    base,
    (file) => new Database(file, { create: true }) as unknown as SqliteDb,
  );
  storage.openForWorkspace("a");
  storage.openForWorkspace("b");
  await storage.removeForWorkspace("a");
  expect(fs.readdirSync(base)).toEqual(["b"]);
  expect(storage.isOpen("a")).toBe(false);
  storage.closeForWorkspace("b");
});
