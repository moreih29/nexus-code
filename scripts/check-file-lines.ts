#!/usr/bin/env bun

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

export const MAX_FILE_LINES = 500;

const ALLOWED_FILE = "scripts/file-lines-allowed.json";
const SOURCE = /^(src|packages\/[^/]+\/src)\/.+\.(ts|tsx)$/;

export function lineCountOf(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

export function fileLineProblems(
  counts: ReadonlyMap<string, number>,
  allowed: Readonly<Record<string, number>>,
  max = MAX_FILE_LINES,
): string[] {
  const problems: string[] = [];
  for (const [path, lines] of counts) {
    const kept = allowed[path];
    if (kept === undefined) {
      if (lines > max) {
        problems.push(`${path}: ${lines} lines, over ${max}; split it`);
      }
    } else if (lines > kept) {
      problems.push(`${path}: ${lines} lines, more than the ${kept} it may keep; split it`);
    } else if (lines <= max) {
      problems.push(`${path}: ${lines} lines, within ${max}; take it off ${ALLOWED_FILE}`);
    } else if (lines < kept) {
      problems.push(`${path}: ${lines} lines; lower its entry in ${ALLOWED_FILE} to ${lines}`);
    }
  }
  for (const path of Object.keys(allowed)) {
    if (!counts.has(path)) problems.push(`${path}: gone; take it off ${ALLOWED_FILE}`);
  }
  return problems;
}

export function sourceFiles(listed: readonly string[]): string[] {
  return listed.filter((path) => SOURCE.test(path) && !path.includes(".generated."));
}

function main(): void {
  const listed = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n");
  const counts = new Map(
    sourceFiles(listed).map((path) => [path, lineCountOf(readFileSync(path, "utf8"))] as const),
  );
  if (process.argv.includes("--write")) {
    const over = [...counts]
      .filter(([, lines]) => lines > MAX_FILE_LINES)
      .sort(([a], [b]) => a.localeCompare(b));
    writeFileSync(ALLOWED_FILE, `${JSON.stringify(Object.fromEntries(over), null, 2)}\n`);
    console.log(`${over.length} files over ${MAX_FILE_LINES} lines written to ${ALLOWED_FILE}`);
    return;
  }
  const allowed = JSON.parse(readFileSync(ALLOWED_FILE, "utf8")) as Record<string, number>;
  const problems = fileLineProblems(counts, allowed);
  if (problems.length > 0) {
    console.error(`✗ Source files over ${MAX_FILE_LINES} lines:\n`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log(`✓ No source file over ${MAX_FILE_LINES} lines beyond ${ALLOWED_FILE}`);
}

if (import.meta.main) main();
