import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { satisfies, validRange } from "semver";

const ROOT = resolve(import.meta.dir, "../../..");

interface Manifest {
  version?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function manifestOf(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
}

function installedInRange(from: string, name: string, range: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) {
      const { version = "" } = manifestOf(candidate);
      if (validRange(range) === null || satisfies(version, range, { includePrerelease: true })) {
        return candidate;
      }
    }
    if (dir === ROOT) return null;
  }
}

test("every packaged dependency is installed in the range its parent asks for", () => {
  const missing: string[] = [];
  const seen = new Set<string>();
  const visit = (dir: string, parent: string) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const { dependencies = {}, optionalDependencies = {} } = manifestOf(dir);
    for (const [name, range] of Object.entries(dependencies)) {
      if (name in optionalDependencies) continue;
      const found = installedInRange(dir, name, range);
      if (found) visit(found, name);
      else missing.push(`${parent} needs ${name}@${range}`);
    }
  };
  visit(ROOT, "package.json");
  expect(missing).toEqual([]);
  expect(seen.size).toBeGreaterThan(100);
});
