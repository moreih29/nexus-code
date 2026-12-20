import { useCallback, useSyncExternalStore } from "react";
import { ipcCallResult, ipcListen } from "@/ipc/client";
import type { BrowserBookmark } from "../../../shared/browser/places";

const NONE: readonly BrowserBookmark[] = [];
const watchers = new Map<string, Set<() => void>>();
const trees = new Map<string, readonly BrowserBookmark[]>();
let stop: (() => void) | null = null;

async function load(key: string): Promise<void> {
  const result = await ipcCallResult("browserPlaces", "bookmarks", key ? { profile: key } : {});
  if (!result.ok || !watchers.has(key)) return;
  trees.set(key, result.value);
  for (const watcher of watchers.get(key) ?? []) watcher();
}

function watch(key: string, watcher: () => void): () => void {
  const known = watchers.get(key) ?? new Set();
  watchers.set(key, known);
  known.add(watcher);
  if (stop === null) {
    stop = ipcListen("browserPlaces", "bookmarksChanged", (payload) => {
      const changed = payload.profile ?? "";
      if (watchers.has(changed)) void load(changed);
    });
  }
  if (known.size === 1) void load(key);
  return () => {
    known.delete(watcher);
    if (known.size > 0) return;
    watchers.delete(key);
    trees.delete(key);
    if (watchers.size > 0 || stop === null) return;
    stop();
    stop = null;
  };
}

export function useBrowserBookmarks(profile: string | null): readonly BrowserBookmark[] {
  const key = profile ?? "";
  const subscribe = useCallback((watcher: () => void) => watch(key, watcher), [key]);
  return useSyncExternalStore(subscribe, () => trees.get(key) ?? NONE);
}
