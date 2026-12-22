import fs from "node:fs";
import { type ChromeSync, chromeSyncProfile } from "../../../shared/browser/chrome-sync";
import { CHROME_BOOKMARK_FILES } from "./chrome-import";
import type { BookmarkDraft, StoredPlace } from "./places";
import type { PlacesBook } from "./places-book";

export const CHROME_SYNC_SETTLE_MS = 1500;
export const CHROME_SYNC_HISTORY_EVERY_MS = 60 * 60_000;

export interface ChromeSyncDeps {
  readonly book: PlacesBook;
  readonly profileDir: (chromeProfile: string) => string | null;
  readonly bookmarks: (chromeProfile: string) => BookmarkDraft[];
  readonly withIcons: (chromeProfile: string, drafts: BookmarkDraft[]) => BookmarkDraft[];
  readonly visits: (chromeProfile: string) => StoredPlace[];
  readonly changed: (profile: string | undefined) => void;
  readonly watch?: (dir: string, onChange: (file: string | null) => void) => () => void;
}

interface Link {
  readonly chromeProfile: string;
  readonly stop: () => void;
  last: string | null;
  settle: ReturnType<typeof setTimeout> | null;
  history: ReturnType<typeof setInterval>;
}

function watchDir(dir: string, onChange: (file: string | null) => void): () => void {
  try {
    const watcher = fs.watch(dir, (_event, file) => onChange(file ? String(file) : null));
    watcher.on("error", () => {});
    return () => watcher.close();
  } catch {
    return () => {};
  }
}

export class ChromeSyncer {
  private readonly links = new Map<string, Link>();

  constructor(private readonly deps: ChromeSyncDeps) {}

  apply(sync: ChromeSync): void {
    for (const [key, link] of this.links) {
      if (sync[key] === link.chromeProfile) continue;
      this.unlink(key, link);
    }
    for (const [key, chromeProfile] of Object.entries(sync)) {
      if (this.links.has(key)) continue;
      const dir = this.deps.profileDir(chromeProfile);
      if (dir === null) continue;
      const watch = this.deps.watch ?? watchDir;
      const link: Link = {
        chromeProfile,
        last: null,
        settle: null,
        stop: watch(dir, (file) => {
          if (file !== null && !(CHROME_BOOKMARK_FILES as readonly string[]).includes(file)) return;
          if (link.settle) clearTimeout(link.settle);
          link.settle = setTimeout(() => {
            link.settle = null;
            this.syncBookmarks(key);
          }, CHROME_SYNC_SETTLE_MS);
          link.settle.unref?.();
        }),
        history: setInterval(() => this.syncVisits(key), CHROME_SYNC_HISTORY_EVERY_MS),
      };
      link.history.unref?.();
      this.links.set(key, link);
      this.deps.book.of(chromeSyncProfile(key)).setMirrored(true);
      this.syncBookmarks(key);
      this.syncVisits(key);
    }
  }

  stop(): void {
    for (const [key, link] of this.links) this.unlink(key, link);
  }

  private unlink(key: string, link: Link): void {
    link.stop();
    if (link.settle) clearTimeout(link.settle);
    clearInterval(link.history);
    this.links.delete(key);
    this.deps.book.of(chromeSyncProfile(key)).setMirrored(false);
  }

  syncBookmarks(key: string): boolean {
    const link = this.links.get(key);
    if (!link) return false;
    try {
      const drafts = this.deps.bookmarks(link.chromeProfile);
      const seen = JSON.stringify(drafts);
      if (seen === link.last) return false;
      link.last = seen;
      const profile = chromeSyncProfile(key);
      this.deps.book.of(profile).importBookmarks(this.deps.withIcons(link.chromeProfile, drafts));
      this.deps.changed(profile);
      return true;
    } catch {
      return false;
    }
  }

  syncVisits(key: string): void {
    const link = this.links.get(key);
    if (!link) return;
    try {
      this.deps.book.of(chromeSyncProfile(key)).add(this.deps.visits(link.chromeProfile));
    } catch {}
  }
}
