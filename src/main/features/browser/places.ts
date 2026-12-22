import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  BROWSER_BOOKMARK_TITLE_MAX,
  BROWSER_BOOKMARK_URL_MAX,
  BROWSER_HISTORY_MAX,
  BROWSER_PLACE_SUGGESTIONS,
  type BrowserBookmark,
  type BrowserPlace,
  type BrowserPlaceCounts,
  type BrowserVisit,
  bookmarkedUrls,
  isBookmarkIcon,
} from "../../../shared/browser/places";

import { changedNode, findNode, insertedNode, movedNode } from "./bookmark-tree";

export interface StoredPlace extends BrowserPlace {
  readonly visits: number;
  readonly lastVisit: number;
}

export interface BookmarkDraft {
  readonly title: string;
  readonly url?: string;
  readonly icon?: string;
  readonly offBar?: boolean;
  readonly children?: readonly BookmarkDraft[];
}

interface StoredBookmark extends BrowserBookmark {
  imported?: boolean;
  offBar?: boolean;
  children?: StoredBookmark[];
}

const URL_MAX = BROWSER_BOOKMARK_URL_MAX;
const TITLE_MAX = BROWSER_BOOKMARK_TITLE_MAX;
const DAY_MS = 86_400_000;
const BOOKMARK_DEPTH_MAX = 40;
const BOOKMARK_NODES_MAX = 10_000;
const VISITS_KEPT = 20_000;
const SAVE_AFTER_MS = 2000;

function storedBookmarks(
  drafts: unknown,
  budget: { left: number },
  depth: number,
  mark: (node: StoredBookmark, draft: Record<string, unknown>) => void,
): StoredBookmark[] {
  if (!Array.isArray(drafts) || depth > BOOKMARK_DEPTH_MAX) return [];
  const nodes: StoredBookmark[] = [];
  for (const draft of drafts as Record<string, unknown>[]) {
    if (!draft || typeof draft !== "object" || budget.left <= 0) continue;
    const title = typeof draft.title === "string" ? draft.title.slice(0, TITLE_MAX) : "";
    const node: StoredBookmark = { id: randomUUID(), title };
    if (typeof draft.url === "string") {
      if (!isKeepablePlaceUrl(draft.url)) continue;
      node.url = draft.url;
      if (isBookmarkIcon(draft.icon)) node.icon = draft.icon;
    } else {
      node.children = storedBookmarks(draft.children, budget, depth + 1, mark);
    }
    mark(node, draft);
    budget.left--;
    nodes.push(node);
  }
  return nodes;
}

function withoutBookmarks(
  nodes: readonly StoredBookmark[],
  gone: (node: StoredBookmark) => boolean,
): StoredBookmark[] {
  const kept: StoredBookmark[] = [];
  for (const node of nodes) {
    if (gone(node)) continue;
    kept.push(node.children ? { ...node, children: withoutBookmarks(node.children, gone) } : node);
  }
  return kept;
}

function ownBookmark(node: StoredBookmark): StoredBookmark {
  const { imported: _imported, offBar: _offBar, ...own } = node;
  return own.children ? { ...own, children: own.children.map(ownBookmark) } : own;
}

function shownBookmarks(nodes: readonly StoredBookmark[]): BrowserBookmark[] {
  return nodes.map((node) =>
    node.children
      ? { id: node.id, title: node.title, children: shownBookmarks(node.children) }
      : {
          id: node.id,
          title: node.title,
          url: node.url,
          ...(node.icon ? { icon: node.icon } : {}),
        },
  );
}

export function isKeepablePlaceUrl(url: string): boolean {
  return url.length <= URL_MAX && /^https?:\/\//i.test(url);
}

function hostAndPath(url: string): string {
  return url
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .toLowerCase();
}

function score(place: StoredPlace, tokens: readonly string[], now: number): number {
  const address = hostAndPath(place.url);
  const title = place.title.toLowerCase();
  let total = 0;
  for (const token of tokens) {
    if (address.startsWith(token)) total += 60;
    else if (address.includes(token)) total += 20;
    else if (title.includes(token)) total += 10;
    else return -1;
  }
  if (place.kind === "bookmark") total += 25;
  total += Math.min(30, Math.log2(place.visits + 1) * 5);
  const age = Math.max(0, now - place.lastVisit) / DAY_MS;
  total += place.lastVisit > 0 ? Math.max(0, 15 - age / 4) : 0;
  return total - Math.min(10, address.length / 40);
}

function countBookmarks(nodes: readonly StoredBookmark[]): number {
  let total = 0;
  for (const node of nodes) total += 1 + (node.children ? countBookmarks(node.children) : 0);
  return total;
}

export class BrowserPlaces {
  private places: Map<string, StoredPlace> | null = null;
  private tree: StoredBookmark[] = [];
  private saving: ReturnType<typeof setTimeout> | null = null;
  private mirrored = false;
  private unreadable = false;

  constructor(private readonly file: string) {}

  private all(): Map<string, StoredPlace> {
    if (this.places) return this.places;
    const places = new Map<string, StoredPlace>();
    this.unreadable = false;
    try {
      const stored = JSON.parse(fs.readFileSync(this.file, "utf8")) as {
        places?: StoredPlace[];
        bookmarks?: unknown;
      };
      this.tree = storedBookmarks(
        stored.bookmarks,
        { left: BOOKMARK_NODES_MAX },
        0,
        (node, raw) => {
          if (typeof raw.id === "string" && raw.id) node.id = raw.id;
          if (raw.imported === true) node.imported = true;
          if (raw.offBar === true) node.offBar = true;
        },
      );
      for (const place of stored.places ?? []) {
        if (typeof place?.url === "string" && isKeepablePlaceUrl(place.url)) {
          places.set(place.url, {
            url: place.url,
            title: typeof place.title === "string" ? place.title : "",
            kind: place.kind === "bookmark" ? "bookmark" : "visit",
            visits: Number.isFinite(place.visits) ? place.visits : 0,
            lastVisit: Number.isFinite(place.lastVisit) ? place.lastVisit : 0,
          });
        }
      }
    } catch (error) {
      this.unreadable = (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
    this.places = places;
    return places;
  }

  private keptFile(): string {
    return `${this.file}.unreadable`;
  }

  private save(): void {
    if (this.saving) clearTimeout(this.saving);
    this.saving = null;
    const places = [...this.all().values()];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (this.unreadable) {
      if (fs.existsSync(this.file)) fs.renameSync(this.file, this.keptFile());
      this.unreadable = false;
    }
    const scratch = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(scratch, JSON.stringify({ places, bookmarks: this.tree }), { mode: 0o600 });
    fs.renameSync(scratch, this.file);
  }

  private saveSoon(): void {
    if (this.saving) return;
    this.saving = setTimeout(() => {
      this.saving = null;
      try {
        this.save();
      } catch {}
    }, SAVE_AFTER_MS);
    this.saving.unref?.();
  }

  setMirrored(mirrored: boolean): void {
    this.mirrored = mirrored;
  }

  private edited(node: StoredBookmark): StoredBookmark {
    return this.mirrored ? node : ownBookmark(node);
  }

  flush(): void {
    if (!this.saving) return;
    try {
      this.save();
    } catch {}
  }

  private matchTree(): void {
    const places = this.all();
    const marked = bookmarkedUrls(this.tree);
    for (const [url, place] of places) {
      if (place.kind !== "bookmark" || marked.has(url)) continue;
      if (place.visits > 0) places.set(url, { ...place, kind: "visit" });
      else places.delete(url);
    }
    const titles = new Map<string, string>();
    const walk = (nodes: readonly StoredBookmark[]) => {
      for (const node of nodes) {
        if (node.url !== undefined && !titles.has(node.url)) titles.set(node.url, node.title);
        if (node.children) walk(node.children);
      }
    };
    walk(this.tree);
    for (const [url, title] of titles) {
      const known = places.get(url);
      places.set(url, {
        url,
        title: title || known?.title || "",
        kind: "bookmark",
        visits: known?.visits ?? 0,
        lastVisit: known?.lastVisit ?? 0,
      });
    }
  }

  private onBar(): StoredBookmark[] {
    return this.tree.filter((node) => node.offBar !== true);
  }

  bookmarks(): BrowserBookmark[] {
    this.all();
    return shownBookmarks(this.onBar());
  }

  importBookmarks(drafts: readonly BookmarkDraft[]): void {
    this.all();
    const kept = withoutBookmarks(this.tree, (node) => node.imported === true);
    const budget = { left: Math.max(0, BOOKMARK_NODES_MAX - countBookmarks(kept)) };
    const marked = bookmarkedUrls(kept);
    const added = storedBookmarks(drafts, budget, 0, (node, draft) => {
      node.imported = true;
      if (draft.offBar === true) node.offBar = true;
    });
    this.tree = [
      ...kept,
      ...withoutBookmarks(
        added,
        (node) => node.url !== undefined && marked.has(node.url) && added.includes(node),
      ),
    ];
    this.matchTree();
    this.save();
  }

  learnIcon(url: string, icon: string): boolean {
    if (!isBookmarkIcon(icon)) return false;
    this.all();
    let learned = false;
    const walk = (nodes: readonly StoredBookmark[]): StoredBookmark[] =>
      nodes.map((node) => {
        if (node.children) return { ...node, children: walk(node.children) };
        if (node.url !== url || node.icon?.startsWith("data:") || node.icon === icon) return node;
        learned = true;
        return { ...node, icon };
      });
    const next = walk(this.tree);
    if (!learned) return false;
    this.tree = next;
    this.save();
    return true;
  }

  setBookmarked(url: string, title: string, on: boolean, icon?: string): boolean {
    if (!isKeepablePlaceUrl(url)) return false;
    this.all();
    const marked = bookmarkedUrls(on ? this.onBar() : this.tree).has(url);
    if (on === marked) return false;
    this.tree = on
      ? [
          ...this.tree,
          {
            id: randomUUID(),
            title: title.slice(0, TITLE_MAX),
            url,
            ...(isBookmarkIcon(icon) ? { icon } : {}),
          },
        ]
      : withoutBookmarks(this.tree, (node) => node.url === url);
    this.matchTree();
    this.save();
    return true;
  }

  removeBookmark(id: string): boolean {
    this.all();
    const before = countBookmarks(this.tree);
    this.tree = withoutBookmarks(this.tree, (node) => node.id === id);
    if (countBookmarks(this.tree) === before) return false;
    this.matchTree();
    this.save();
    return true;
  }

  renameBookmark(id: string, title: string): boolean {
    this.all();
    const node = findNode(this.tree, id);
    const next = title.trim().slice(0, TITLE_MAX);
    if (!node || !next || node.title === next) return false;
    this.tree = changedNode(this.tree, id, (known) => ({ ...this.edited(known), title: next }));
    this.matchTree();
    this.save();
    return true;
  }

  addBookmarkFolder(title: string, parentId: string | null): string | null {
    this.all();
    const name = title.trim().slice(0, TITLE_MAX);
    if (!name || countBookmarks(this.tree) >= BOOKMARK_NODES_MAX) return null;
    const folder: StoredBookmark = { id: randomUUID(), title: name, children: [] };
    const next = insertedNode(this.tree, folder, parentId, null);
    if (!next) return null;
    this.tree = next;
    this.save();
    return folder.id;
  }

  moveBookmark(id: string, parentId: string | null, beforeId: string | null): boolean {
    this.all();
    const next = movedNode(this.tree, id, parentId, beforeId, (node) => this.edited(node));
    if (!next) return false;
    this.tree = next;
    this.save();
    return true;
  }

  visit(url: string, title: string, now: number = Date.now()): void {
    if (!isKeepablePlaceUrl(url)) return;
    const places = this.all();
    const known = places.get(url);
    places.set(url, {
      url,
      title: (title || known?.title || "").slice(0, TITLE_MAX),
      kind: known?.kind ?? "visit",
      visits: (known?.visits ?? 0) + 1,
      lastVisit: now,
    });
    if (places.size > VISITS_KEPT + BOOKMARK_NODES_MAX) this.dropOldVisits();
    this.saveSoon();
  }

  retitle(url: string, title: string): void {
    const known = this.all().get(url);
    if (!known || !title || known.title === title || known.visits === 0) return;
    this.all().set(url, { ...known, title: title.slice(0, TITLE_MAX) });
    this.saveSoon();
  }

  private dropOldVisits(): void {
    const places = this.all();
    const visits = [...places.values()]
      .filter((place) => place.kind === "visit")
      .sort((a, b) => b.lastVisit - a.lastVisit);
    for (const place of visits.slice(VISITS_KEPT)) places.delete(place.url);
  }

  add(found: readonly StoredPlace[]): BrowserPlaceCounts {
    const places = this.all();
    let bookmarks = 0;
    let visits = 0;
    for (const place of found) {
      if (!isKeepablePlaceUrl(place.url)) continue;
      const known = places.get(place.url);
      const kind = known?.kind === "bookmark" ? "bookmark" : place.kind;
      places.set(place.url, {
        url: place.url,
        title: (place.title || known?.title || "").slice(0, TITLE_MAX),
        kind,
        visits: Math.max(known?.visits ?? 0, place.visits),
        lastVisit: Math.max(known?.lastVisit ?? 0, place.lastVisit),
      });
      if (place.kind === "bookmark") bookmarks++;
      else visits++;
    }
    this.save();
    return { bookmarks, visits };
  }

  history(query: string, limit: number = BROWSER_HISTORY_MAX): BrowserVisit[] {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    const visited: StoredPlace[] = [];
    for (const place of this.all().values()) {
      if (place.visits <= 0 || place.lastVisit <= 0) continue;
      const text = `${place.url} ${place.title}`.toLowerCase();
      if (tokens.every((token) => text.includes(token))) visited.push(place);
    }
    visited.sort((a, b) => b.lastVisit - a.lastVisit);
    return visited
      .slice(0, limit)
      .map((place) => ({ url: place.url, title: place.title, visitedAt: place.lastVisit }));
  }

  private forget(place: StoredPlace): void {
    if (place.kind === "bookmark") {
      this.all().set(place.url, { ...place, visits: 0, lastVisit: 0 });
    } else {
      this.all().delete(place.url);
    }
  }

  removeVisit(url: string): boolean {
    const known = this.all().get(url);
    if (!known || known.visits <= 0) return false;
    this.forget(known);
    this.save();
    return true;
  }

  clearVisits(since: number): number {
    let cleared = 0;
    for (const place of [...this.all().values()]) {
      if (place.visits <= 0 || place.lastVisit < since) continue;
      this.forget(place);
      cleared++;
    }
    if (cleared > 0) this.save();
    if (since <= 0) this.dropUnreadable();
    return cleared;
  }

  private dropUnreadable(): void {
    fs.rmSync(this.keptFile(), { force: true });
    if (!this.unreadable) return;
    fs.rmSync(this.file, { force: true });
    this.unreadable = false;
  }

  counts(): BrowserPlaceCounts {
    let bookmarks = 0;
    let visits = 0;
    for (const place of this.all().values()) {
      if (place.kind === "bookmark") bookmarks++;
      else visits++;
    }
    return { bookmarks, visits };
  }

  clear(): void {
    if (this.saving) clearTimeout(this.saving);
    this.saving = null;
    this.places = new Map();
    this.tree = [];
    this.unreadable = false;
    fs.rmSync(this.file, { force: true });
    fs.rmSync(this.keptFile(), { force: true });
  }

  search(query: string, now: number = Date.now()): BrowserPlace[] {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];
    const ranked: { place: StoredPlace; score: number }[] = [];
    for (const place of this.all().values()) {
      const points = score(place, tokens, now);
      if (points >= 0) ranked.push({ place, score: points });
    }
    ranked.sort((a, b) => b.score - a.score || a.place.url.length - b.place.url.length);
    return ranked
      .slice(0, BROWSER_PLACE_SUGGESTIONS)
      .map(({ place }) => ({ url: place.url, title: place.title, kind: place.kind }));
  }
}
