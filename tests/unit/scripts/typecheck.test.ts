import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { seedRecords } from "../../../scripts/typecheck";

const RECORDS = [
  "out/shared/a.d.ts",
  "out/remote-protocol/a.d.ts",
  "out/tsconfig.tsbuildinfo",
  "tsconfig.shared.tsbuildinfo",
  "tsconfig.main.tsbuildinfo",
  "tsconfig.preload.tsbuildinfo",
  "tsconfig.renderer.tsbuildinfo",
];

let root: string;
let from: string;
let to: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nexus-typecheck-"));
  from = join(root, "from");
  to = join(root, "to");
  mkdirSync(to);
  for (const path of RECORDS) {
    mkdirSync(dirname(join(from, path)), { recursive: true });
    writeFileSync(join(from, path), path);
  }
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a new checkout starts from the main checkout's records", () => {
  mkdirSync(join(from, "out/renderer"));
  expect(seedRecords(from, to)).toBe(true);
  for (const path of RECORDS) expect(readFileSync(join(to, path), "utf8")).toBe(path);
  expect(existsSync(join(to, "out/renderer"))).toBe(false);
});

test("a checkout with records of its own keeps them", () => {
  writeFileSync(join(to, "tsconfig.shared.tsbuildinfo"), "own");
  expect(seedRecords(from, to)).toBe(false);
  expect(readFileSync(join(to, "tsconfig.shared.tsbuildinfo"), "utf8")).toBe("own");
  expect(existsSync(join(to, "tsconfig.main.tsbuildinfo"))).toBe(false);
});

test("incomplete records, and a checkout's own, are not copied", () => {
  expect(seedRecords(from, from)).toBe(false);
  rmSync(join(from, "out/shared"), { recursive: true });
  expect(seedRecords(from, to)).toBe(false);
  expect(existsSync(join(to, "tsconfig.main.tsbuildinfo"))).toBe(false);
});
