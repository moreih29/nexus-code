import { limitLog } from "../../shared/log/limit";
import { createLogger } from "../../shared/log/renderer";
import type { Logger } from "../../shared/log/types";
import { useTabsStore } from "../state/stores/tabs";
import { reportError } from "./recent-errors/report";

export const STALL_MS = 1_000;
const SLEPT_MS = 120_000;
const TOP_SCRIPTS = 3;
const LINE_INTERVAL_MS = 10_000;

export interface FrameScript {
  readonly duration: number;
  readonly invokerType?: string;
  readonly sourceURL?: string;
  readonly sourceFunctionName?: string;
  readonly sourceCharPosition?: number;
  readonly forcedStyleAndLayoutDuration?: number;
}

export interface SlowEntry {
  readonly entryType: string;
  readonly startTime: number;
  readonly duration: number;
  readonly styleAndLayoutStart?: number;
  readonly scripts?: readonly FrameScript[];
}

function scriptText(script: FrameScript): string {
  const file = (script.sourceURL ?? "").split(/[?#]/)[0]?.split(/[\\/]/).pop();
  const place =
    file && (script.sourceCharPosition ?? -1) >= 0 ? `${file}:${script.sourceCharPosition}` : file;
  const name = script.sourceFunctionName || script.invokerType || "script";
  const layout = Math.round(script.forcedStyleAndLayoutDuration ?? 0);
  const took = `${Math.round(script.duration)}ms${layout > 0 ? ` (layout ${layout}ms)` : ""}`;
  return `${name}${place ? ` at ${place}` : ""} ${took}`;
}

export function stallLine(entry: SlowEntry, page: { hidden: boolean; tabs: number }): string {
  const parts = [`hidden=${page.hidden}`, `tabs=${page.tabs}`];
  if (entry.scripts) {
    const top = [...entry.scripts].sort((a, b) => b.duration - a.duration).slice(0, TOP_SCRIPTS);
    const layoutAt = entry.styleAndLayoutStart ?? 0;
    const layout = layoutAt > 0 ? entry.startTime + entry.duration - layoutAt : 0;
    parts.push(`style and layout ${Math.round(layout)}ms`);
    parts.push(top.length > 0 ? `scripts: ${top.map(scriptText).join(", ")}` : "no script seen");
  }
  return `the page was held for ${Math.round(entry.duration)}ms (${parts.join(", ")})`;
}

export function noteStalls(
  entries: readonly SlowEntry[],
  log: ReturnType<typeof limitLog>,
  page: () => { hidden: boolean; tabs: number },
  report: (line: string) => void,
): void {
  for (const entry of entries) {
    if (entry.duration < STALL_MS || entry.duration > SLEPT_MS) continue;
    const seen = page();
    if (entry.entryType === "longtask" && !seen.hidden) continue;
    const line = stallLine(entry, seen);
    log.log("warn", entry.entryType, line);
    report(line);
  }
}

function pageNow(): { hidden: boolean; tabs: number } {
  const tabs = Object.values(useTabsStore.getState().byWorkspace).reduce(
    (sum, byId) => sum + Object.keys(byId ?? {}).length,
    0,
  );
  return { hidden: document.hidden, tabs };
}

function reportStall(line: string): void {
  reportError("render", ["page_held"], undefined, line);
}

export function installPageStallLogger(logger: Logger = createLogger("page-stalls")): void {
  if (typeof PerformanceObserver === "undefined") return;
  const limited = limitLog(logger, { intervalMs: LINE_INTERVAL_MS });
  const observer = new PerformanceObserver((list) =>
    noteStalls(list.getEntries() as unknown as SlowEntry[], limited, pageNow, reportStall),
  );
  for (const type of ["long-animation-frame", "longtask"]) {
    if (PerformanceObserver.supportedEntryTypes.includes(type)) {
      observer.observe({ type, buffered: true });
    }
  }
}
