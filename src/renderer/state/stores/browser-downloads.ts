import { useSyncExternalStore } from "react";
import { ipcCallResult, ipcListen } from "@/ipc/client";
import type { BrowserDownload } from "../../../shared/browser/downloads";

const NONE: readonly BrowserDownload[] = [];
const watchers = new Set<() => void>();
let downloads: readonly BrowserDownload[] = NONE;
let stop: (() => void) | null = null;

function set(next: readonly BrowserDownload[]): void {
  downloads = next;
  for (const watcher of watchers) watcher();
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  if (stop === null) {
    stop = ipcListen("browserDownloads", "changed", (payload) => set(payload.downloads));
    void ipcCallResult("browserDownloads", "list", undefined).then((result) => {
      if (result.ok && downloads === NONE) set(result.value);
    });
  }
  return () => {
    watchers.delete(watcher);
    if (watchers.size > 0 || stop === null) return;
    stop();
    stop = null;
  };
}

export function useBrowserDownloads(): readonly BrowserDownload[] {
  return useSyncExternalStore(watch, () => downloads);
}
