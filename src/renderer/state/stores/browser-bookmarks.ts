import { useSyncExternalStore } from "react";
import { ipcCallResult, ipcListen } from "@/ipc/client";
import type { BrowserBookmark } from "../../../shared/browser/places";

const NONE: readonly BrowserBookmark[] = [];
const watchers = new Set<() => void>();
let tree: readonly BrowserBookmark[] = NONE;
let stop: (() => void) | null = null;

async function load(): Promise<void> {
  const result = await ipcCallResult("browserPlaces", "bookmarks", undefined);
  if (!result.ok) return;
  tree = result.value;
  for (const watcher of watchers) watcher();
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  if (stop === null) {
    stop = ipcListen("browserPlaces", "bookmarksChanged", () => void load());
    void load();
  }
  return () => {
    watchers.delete(watcher);
    if (watchers.size > 0 || stop === null) return;
    stop();
    stop = null;
  };
}

export function useBrowserBookmarks(): readonly BrowserBookmark[] {
  return useSyncExternalStore(watch, () => tree);
}
