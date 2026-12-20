import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  noteRemovedProfile,
  removeProfileFolders,
} from "../../../../../src/main/features/browser/profile-folders";

let userData: string;
const folder = (id: string) => path.join(userData, "Partitions", `profile-${id}`);

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "profile-folders-"));
  for (const id of ["gone0001", "kept0001", "back0001"]) {
    fs.mkdirSync(folder(id), { recursive: true });
    fs.writeFileSync(path.join(folder(id), "Cookies"), "x");
  }
});

afterEach(() => {
  try {
    fs.rmSync(userData, { recursive: true, force: true });
  } catch (error) {
    if (process.platform !== "win32") throw error;
  }
});

test("removes only the folders of profiles that were deleted", () => {
  noteRemovedProfile(userData, "gone0001");
  noteRemovedProfile(userData, "gone0001");
  noteRemovedProfile(userData, "back0001");
  removeProfileFolders(userData, ["kept0001", "back0001"]);
  expect(fs.existsSync(folder("gone0001"))).toBe(false);
  expect(fs.existsSync(folder("kept0001"))).toBe(true);
  expect(fs.existsSync(folder("back0001"))).toBe(true);
  expect(fs.existsSync(path.join(userData, "browser-profiles-removed.json"))).toBe(false);
});

test("leaves every folder alone when nothing was deleted", () => {
  removeProfileFolders(userData, []);
  expect(fs.existsSync(folder("gone0001"))).toBe(true);
  expect(fs.existsSync(folder("kept0001"))).toBe(true);
});

test("ignores a list that names anything but a profile", () => {
  fs.writeFileSync(path.join(userData, "browser-profiles-removed.json"), '["../../etc"]');
  removeProfileFolders(userData, []);
  expect(fs.existsSync(folder("kept0001"))).toBe(true);
});
