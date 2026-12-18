import * as fs from "node:fs";
import * as path from "node:path";
import { type CrashReporter, crashReporter } from "electron";
import type { Logger } from "../../shared/log/types";

export const KEPT_DUMPS = 5;
const DUMP_DEPTH = 2;

export interface DumpFile {
  readonly name: string;
  readonly file: string;
  readonly at: number;
}

export interface DumpFs {
  list(dir: string): DumpFile[];
  remove(file: string): void;
}

export const realDumpFs: DumpFs = {
  list(dir) {
    const found: DumpFile[] = [];
    const walk = (at: string, depth: number) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(at, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const file = path.join(at, entry.name);
        if (entry.isDirectory()) {
          if (depth > 0) walk(file, depth - 1);
          continue;
        }
        if (!entry.isFile() || !entry.name.endsWith(".dmp")) continue;
        try {
          found.push({ name: entry.name, file, at: fs.statSync(file).mtimeMs });
        } catch {}
      }
    };
    walk(dir, DUMP_DEPTH);
    return found;
  },
  remove(file) {
    fs.rmSync(file, { force: true });
  },
};

export function startCrashDumps(reporter: Pick<CrashReporter, "start"> = crashReporter): void {
  reporter.start({ uploadToServer: false });
}

export function noteCrashDumps(
  dir: string,
  cutShortSince: number | null,
  logger: Pick<Logger, "warn">,
  dumpFs: DumpFs = realDumpFs,
): void {
  const dumps = dumpFs.list(dir).sort((a, b) => b.at - a.at);
  for (const old of dumps.slice(KEPT_DUMPS)) {
    try {
      dumpFs.remove(old.file);
    } catch {}
  }
  if (cutShortSince === null) return;
  const fresh = dumps.slice(0, KEPT_DUMPS).filter((dump) => dump.at >= cutShortSince);
  if (fresh.length === 0) return;
  logger.warn(
    `The previous run left ${fresh.length === 1 ? "a crash dump" : `${fresh.length} crash dumps`} ` +
      `in the app data's Crashpad folder: ${fresh.map((dump) => dump.name).join(", ")}`,
  );
}
