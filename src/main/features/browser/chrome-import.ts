import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type ChromeProfile, ChromeProfileIdSchema } from "../../../shared/browser/places";
import { type BookmarkDraft, isKeepablePlaceUrl, type StoredPlace } from "./places";

const HISTORY_ROWS = 5000;
const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000;
const BOOKMARK_DEPTH_MAX = 40;

export interface HistoryDb {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
  close(): void;
}

export type OpenHistoryDb = (file: string) => HistoryDb;

export function chromeDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): string | null {
  if (env.NEXUS_CHROME_DATA_DIR) return env.NEXUS_CHROME_DATA_DIR;
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Google", "Chrome");
  }
  if (platform === "win32") {
    const local = env.LOCALAPPDATA;
    return local ? path.join(local, "Google", "Chrome", "User Data") : null;
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "google-chrome");
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export const CHROME_BOOKMARK_FILES = ["AccountBookmarks", "Bookmarks"] as const;

function hasPlaces(dir: string): boolean {
  return [...CHROME_BOOKMARK_FILES, "History"].some((file) => fs.existsSync(path.join(dir, file)));
}

export function isChromeFolderBlocked(dataDir: string | null): boolean {
  if (!dataDir) return false;
  try {
    fs.readdirSync(dataDir);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM" || code === "EACCES";
  }
}

export function listChromeProfiles(dataDir: string | null): ChromeProfile[] {
  if (!dataDir) return [];
  let names: string[];
  try {
    names = fs.readdirSync(dataDir);
  } catch {
    return [];
  }
  const state = readJson(path.join(dataDir, "Local State")) as {
    profile?: { info_cache?: Record<string, { name?: unknown }> };
  } | null;
  const known = state?.profile?.info_cache ?? {};
  return names
    .filter(
      (id) => ChromeProfileIdSchema.safeParse(id).success && hasPlaces(path.join(dataDir, id)),
    )
    .map((id) => {
      const name = known[id]?.name;
      return { id, name: typeof name === "string" && name.trim() ? name.trim() : id };
    })
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

export function chromeTime(value: unknown): number {
  const micros = Number(value);
  if (!Number.isFinite(micros) || micros <= 0) return 0;
  return Math.max(0, Math.round(micros / 1000 - CHROME_EPOCH_OFFSET_MS));
}

interface BookmarkNode {
  type?: unknown;
  url?: unknown;
  name?: unknown;
  children?: unknown;
}

function bookmarkDrafts(nodes: unknown, depth: number): BookmarkDraft[] {
  if (!Array.isArray(nodes) || depth > BOOKMARK_DEPTH_MAX) return [];
  const drafts: BookmarkDraft[] = [];
  for (const node of nodes as (BookmarkNode | null)[]) {
    if (!node || typeof node !== "object") continue;
    const title = typeof node.name === "string" ? node.name : "";
    if (node.type === "url") {
      if (typeof node.url === "string" && isKeepablePlaceUrl(node.url)) {
        drafts.push({ title, url: node.url });
      }
    } else if (node.type === "folder") {
      drafts.push({ title, children: bookmarkDrafts(node.children, depth + 1) });
    }
  }
  return drafts;
}

export function readChromeBookmarks(profileDir: string): BookmarkDraft[] {
  const bar: BookmarkDraft[] = [];
  const offBar = new Map<string, { title: string; children: BookmarkDraft[] }>();
  for (const name of CHROME_BOOKMARK_FILES) {
    const file = readJson(path.join(profileDir, name)) as {
      roots?: Record<string, BookmarkNode | null>;
    } | null;
    const roots = file?.roots ?? {};
    bar.push(...bookmarkDrafts(roots.bookmark_bar?.children, 0));
    for (const [key, root] of Object.entries(roots)) {
      if (key === "bookmark_bar" || !root || typeof root !== "object") continue;
      const children = bookmarkDrafts(root.children, 1);
      if (children.length === 0) continue;
      const known = offBar.get(key);
      if (known) known.children.push(...children);
      else offBar.set(key, { title: typeof root.name === "string" ? root.name : key, children });
    }
  }
  return [...bar, ...[...offBar.values()].map((root) => ({ ...root, offBar: true as const }))];
}

export function countBookmarkDrafts(drafts: readonly BookmarkDraft[]): number {
  let total = 0;
  for (const draft of drafts) {
    total += draft.children ? countBookmarkDrafts(draft.children) : 1;
  }
  return total;
}

const DB_COPY = /^chrome-(history|cookies|favicons|logins)-\d+-\d+\.db$/;

function removeCopy(file: string): void {
  try {
    fs.rmSync(file, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  } catch {}
}

export function readChromeDb<T>(
  source: string,
  kind: "history" | "cookies" | "favicons" | "logins",
  scratchDir: string,
  open: OpenHistoryDb,
  read: (db: HistoryDb) => T,
): T {
  fs.mkdirSync(scratchDir, { recursive: true });
  for (const left of fs.readdirSync(scratchDir)) {
    if (DB_COPY.test(left)) removeCopy(path.join(scratchDir, left));
  }
  const copy = path.join(scratchDir, `chrome-${kind}-${process.pid}-${Date.now()}.db`);
  fs.copyFileSync(source, copy);
  try {
    const db = open(copy);
    try {
      return read(db);
    } finally {
      db.close();
    }
  } finally {
    removeCopy(copy);
  }
}

export function readChromeHistory(
  profileDir: string,
  scratchDir: string,
  open: OpenHistoryDb,
): StoredPlace[] {
  const source = path.join(profileDir, "History");
  if (!fs.existsSync(source)) return [];
  return readChromeDb(source, "history", scratchDir, open, (db) => {
    const rows = db
      .prepare(
        `SELECT url, title, visit_count, last_visit_time FROM urls
         WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT ?`,
      )
      .all(HISTORY_ROWS) as {
      url: unknown;
      title: unknown;
      visit_count: unknown;
      last_visit_time: unknown;
    }[];
    return rows
      .filter((row) => typeof row.url === "string" && isKeepablePlaceUrl(row.url))
      .map((row) => ({
        url: row.url as string,
        title: typeof row.title === "string" ? row.title : "",
        kind: "visit" as const,
        visits: Number.isFinite(Number(row.visit_count)) ? Number(row.visit_count) : 0,
        lastVisit: chromeTime(row.last_visit_time),
      }));
  });
}

const ICON_SIZE_WANTED = 32;
const ICON_BYTES_MAX = 16_000;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

export function readChromeFavicons(
  profileDir: string,
  scratchDir: string,
  open: OpenHistoryDb,
  wanted: ReadonlySet<string>,
): Map<string, string> {
  const source = path.join(profileDir, "Favicons");
  const icons = new Map<string, string>();
  if (wanted.size === 0 || !fs.existsSync(source)) return icons;
  const rows = readChromeDb(source, "favicons", scratchDir, open, (db) =>
    db
      .prepare(
        `SELECT m.page_url AS url, b.image_data AS data, b.width AS width
         FROM icon_mapping m JOIN favicon_bitmaps b ON b.icon_id = m.icon_id
         WHERE b.width BETWEEN 16 AND 64 AND b.image_data IS NOT NULL`,
      )
      .all(),
  ) as { url: unknown; data: unknown; width: unknown }[];
  const distance = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.url !== "string" || !wanted.has(row.url)) continue;
    if (!(row.data instanceof Uint8Array)) continue;
    const data = Buffer.from(row.data);
    if (data.length > ICON_BYTES_MAX || !data.subarray(0, 4).equals(PNG_MAGIC)) continue;
    const off = Math.abs(Number(row.width) - ICON_SIZE_WANTED);
    if (off >= (distance.get(row.url) ?? Number.POSITIVE_INFINITY)) continue;
    distance.set(row.url, off);
    icons.set(row.url, `data:image/png;base64,${data.toString("base64")}`);
  }
  return icons;
}

function draftUrls(drafts: readonly BookmarkDraft[], into: Set<string>): Set<string> {
  for (const draft of drafts) {
    if (draft.url !== undefined) into.add(draft.url);
    if (draft.children) draftUrls(draft.children, into);
  }
  return into;
}

function withIcons(
  drafts: readonly BookmarkDraft[],
  icons: ReadonlyMap<string, string>,
): BookmarkDraft[] {
  return drafts.map((draft) => {
    if (draft.children) return { ...draft, children: withIcons(draft.children, icons) };
    const icon = draft.url === undefined ? undefined : icons.get(draft.url);
    return icon ? { ...draft, icon } : draft;
  });
}

export interface ChromeProfilePlaces {
  readonly visits: StoredPlace[];
  readonly bookmarks: BookmarkDraft[];
}

export function chromeProfileDir(dataDir: string, profileId: string): string {
  return path.join(dataDir, ChromeProfileIdSchema.parse(profileId));
}

export function chromeBookmarkIcons(
  profileDir: string,
  scratchDir: string,
  open: OpenHistoryDb,
  bookmarks: readonly BookmarkDraft[],
): BookmarkDraft[] {
  try {
    return withIcons(
      bookmarks,
      readChromeFavicons(profileDir, scratchDir, open, draftUrls(bookmarks, new Set())),
    );
  } catch {
    return [...bookmarks];
  }
}

export function readChromeProfile(
  dataDir: string,
  profileId: string,
  scratchDir: string,
  open: OpenHistoryDb,
): ChromeProfilePlaces {
  const profileDir = chromeProfileDir(dataDir, profileId);
  return {
    visits: readChromeHistory(profileDir, scratchDir, open),
    bookmarks: chromeBookmarkIcons(profileDir, scratchDir, open, readChromeBookmarks(profileDir)),
  };
}
