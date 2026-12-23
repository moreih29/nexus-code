#!/usr/bin/env bun

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SHARED = "tsconfig.shared.json";
const PROGRAMS = ["tsconfig.main.json", "tsconfig.preload.json", "tsconfig.renderer.json"];
const SHARED_RECORD = "tsconfig.shared.tsbuildinfo";
const RECORDS = [
  "out/shared",
  "out/remote-protocol",
  "out/tsconfig.tsbuildinfo",
  "tsconfig.main.tsbuildinfo",
  "tsconfig.preload.tsbuildinfo",
  "tsconfig.renderer.tsbuildinfo",
];

export function seedRecords(from: string, to: string): boolean {
  const source = join(from, SHARED_RECORD);
  if (resolve(from) === resolve(to) || existsSync(join(to, SHARED_RECORD))) return false;
  if (!existsSync(source) || RECORDS.some((path) => !existsSync(join(from, path)))) return false;
  const before = readFileSync(source);
  for (const path of RECORDS) {
    cpSync(join(from, path), join(to, path), { recursive: true, preserveTimestamps: true });
  }
  if (!before.equals(readFileSync(source))) return false;
  cpSync(source, join(to, SHARED_RECORD), { preserveTimestamps: true });
  return true;
}

function mainCheckout(): string | undefined {
  try {
    const args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    return dirname(execFileSync("git", args, { encoding: "utf8" }).trim());
  } catch {
    return undefined;
  }
}

async function tsc(...args: string[]): Promise<boolean> {
  const run = Bun.spawn(["bunx", "tsc", ...args], { stdout: "pipe", stderr: "inherit" });
  const output = await new Response(run.stdout).text();
  process.stdout.write(output);
  return (await run.exited) === 0;
}

if (import.meta.main) {
  const main = mainCheckout();
  if (main) seedRecords(main, process.cwd());
  const shared = await tsc("-b", SHARED);
  const programs = await Promise.all(PROGRAMS.map((project) => tsc("-p", project)));
  if (!shared || programs.includes(false)) process.exit(1);
}
