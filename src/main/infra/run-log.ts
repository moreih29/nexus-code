import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Logger } from "../../shared/log/types";

export interface StartInfo {
  version: string;
  packaged: boolean;
  platform: string;
  osRelease: string;
  arch: string;
  locale: string;
  electron: string;
  readyMs: number;
}

export function startLine(info: StartInfo): string {
  return (
    `NexusCode started: version=${info.version} packaged=${info.packaged} ` +
    `os=${info.platform} ${info.osRelease} arch=${info.arch} locale=${info.locale} ` +
    `electron=${info.electron} readyMs=${Math.round(info.readyMs)}`
  );
}

export function quitLine(uptimeMs: number, reason?: string): string {
  return `NexusCode quit: uptime=${Math.round(uptimeMs / 1000)}s${reason ? ` (${reason})` : ""}`;
}

export interface MarkerFs {
  read(file: string): string | null;
  write(file: string, text: string): void;
  remove(file: string): void;
}

export const realMarkerFs: MarkerFs = {
  read(file) {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return null;
    }
  },
  write(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const draft = `${file}.new`;
    fs.writeFileSync(draft, text);
    fs.renameSync(draft, file);
  },
  remove(file) {
    fs.rmSync(file, { force: true });
  },
};

export interface MemoryNote {
  readonly mainMb: number;
  readonly appMb: number;
  readonly freeMb: number;
  readonly totalMb: number;
  readonly trees?: { readonly count: number; readonly mb: number; readonly top: readonly string[] };
}

const REASON_MAX = 120;

function wholeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

function memoryText(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const note = value as Record<string, unknown>;
  const [main, all, free, total] = [note.mainMb, note.appMb, note.freeMb, note.totalMb].map(
    wholeNumber,
  );
  if (main === null || all === null || free === null || total === null) return null;
  return (
    `memory then: main ${main} MB, app processes ${all} MB, ` +
    `${treesText(note.trees)}system ${free} of ${total} MB free`
  );
}

function treesText(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const trees = value as Record<string, unknown>;
  const count = wholeNumber(trees.count);
  const mb = wholeNumber(trees.mb);
  if (count === null || mb === null) return "";
  const top = Array.isArray(trees.top)
    ? trees.top.filter((item): item is string => typeof item === "string").slice(0, 3)
    : [];
  const largest = top.length
    ? ` (largest: ${top.map((item) => item.slice(0, 60)).join("; ")})`
    : "";
  return `${counted(count, "process tree")} under the workspace agents ${mb} MB${largest}, `;
}

function previousRun(
  marker: string,
  bootedAt: number,
): { startedAt: number; detail: string } | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(marker) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const startedAt = wholeNumber(parsed.startedAt);
  if (startedAt === null) return null;
  const version = typeof parsed.version === "string" ? parsed.version.slice(0, 40) : "";
  const aliveAt = wholeNumber(parsed.aliveAt);
  const parts = [`started ${new Date(startedAt).toISOString()}`, `version=${version}`];
  if (aliveAt !== null) {
    const seconds = Math.max(0, Math.round((aliveAt - startedAt) / 1000));
    parts.push(`last seen alive ${new Date(aliveAt).toISOString()} after ${seconds}s`);
  }
  const memory = memoryText(parsed.memory);
  if (memory) parts.push(memory);
  if (typeof parsed.leaving === "string" && parsed.leaving !== "") {
    parts.push(`it was quitting: ${parsed.leaving.slice(0, REASON_MAX)}`);
  }
  if (bootedAt > (aliveAt ?? startedAt)) parts.push("the computer has restarted since");
  return { startedAt, detail: ` (${parts.join(", ")})` };
}

export interface Run {
  readonly cutShortSince: number | null;
  readonly ended: boolean;
  alive(memory: MemoryNote): void;
  because(reason: string): void;
  quit(logger: Pick<Logger, "info">, reason?: string): void;
}

export function beginRun(
  markerFile: string,
  version: string,
  logger: Pick<Logger, "warn">,
  now: () => number = Date.now,
  markerFs: MarkerFs = realMarkerFs,
  machineUpMs: () => number = () => os.uptime() * 1000,
): Run {
  const startedAt = now();
  const before = markerFs.read(markerFile);
  let cutShortSince: number | null = null;
  if (before !== null) {
    const previous = previousRun(before, startedAt - machineUpMs());
    if (previous) cutShortSince = previous.startedAt;
    logger.warn(`The previous run ended without a quit line${previous?.detail ?? ""}`);
  }
  let aliveAt: number | undefined;
  let memory: MemoryNote | undefined;
  let leaving: string | undefined;
  let ended = false;
  const mark = () => {
    try {
      markerFs.write(
        markerFile,
        JSON.stringify({
          startedAt,
          version,
          ...(aliveAt === undefined ? {} : { aliveAt }),
          ...(memory ? { memory } : {}),
          ...(leaving === undefined ? {} : { leaving }),
        }),
      );
    } catch {}
  };
  mark();
  return {
    cutShortSince,
    get ended() {
      return ended;
    },
    alive(note) {
      if (ended) return;
      aliveAt = now();
      memory = note;
      mark();
    },
    because(reason) {
      if (ended || leaving !== undefined) return;
      leaving = reason.slice(0, REASON_MAX);
      aliveAt = now();
      mark();
    },
    quit(out, reason) {
      if (ended) return;
      ended = true;
      out.info(quitLine(now() - startedAt, reason ?? leaving));
      try {
        markerFs.remove(markerFile);
      } catch {}
    },
  };
}

export function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
