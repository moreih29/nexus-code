import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChromeSyncer } from "../../../../../src/main/features/browser/chrome-sync";
import type { BookmarkDraft } from "../../../../../src/main/features/browser/places";
import { PlacesBook } from "../../../../../src/main/features/browser/places-book";
import type { BrowserBookmark } from "../../../../../src/shared/browser/places";

let book: PlacesBook;
let chrome: Record<string, BookmarkDraft[]>;
let changed: (string | undefined)[];
let watchers: Map<string, (file: string | null) => void>;
let iconReads: number;
let syncer: ChromeSyncer;

const titles = (nodes: readonly BrowserBookmark[]): unknown[] =>
  nodes.map((node) => (node.children ? [node.title, titles(node.children)] : node.title));

beforeEach(() => {
  book = new PlacesBook(fs.mkdtempSync(path.join(os.tmpdir(), "chrome-sync-")));
  chrome = { Default: [{ title: "Docs", url: "https://docs.example.com/" }] };
  changed = [];
  watchers = new Map();
  iconReads = 0;
  syncer = new ChromeSyncer({
    book,
    profileDir: (profile) => (chrome[profile] ? `/chrome/${profile}` : null),
    bookmarks: (profile) => chrome[profile] ?? [],
    withIcons: (_profile, drafts) => {
      iconReads += 1;
      return drafts;
    },
    visits: () => [
      { url: "https://example.com/seen", title: "Seen", kind: "visit", visits: 2, lastVisit: 5 },
    ],
    changed: (profile) => changed.push(profile),
    watch: (dir, onChange) => {
      watchers.set(dir, onChange);
      return () => watchers.delete(dir);
    },
  });
});

afterEach(() => {
  syncer.stop();
  book.flush();
});

describe("keeping bookmarks in sync with Chrome", () => {
  test("a linked profile takes Chrome's bookmarks and history at once", () => {
    syncer.apply({ default: "Default" });
    expect(titles(book.of(undefined).bookmarks())).toEqual(["Docs"]);
    expect(book.of(undefined).history("")).toHaveLength(1);
    expect(changed).toEqual([undefined]);
    expect([...watchers.keys()]).toEqual(["/chrome/Default"]);
  });

  test("a change in Chrome replaces the imported bookmarks and keeps the user's own", () => {
    syncer.apply({ default: "Default" });
    book.of(undefined).setBookmarked("https://example.org/mine", "Mine", true);
    chrome.Default = [
      { title: "Folder", children: [{ title: "New", url: "https://new.example.com/" }] },
    ];
    expect(syncer.syncBookmarks("default")).toBe(true);
    expect(titles(book.of(undefined).bookmarks())).toEqual(["Mine", ["Folder", ["New"]]]);
  });

  test("an unchanged file is not imported again", () => {
    syncer.apply({ default: "Default" });
    expect(syncer.syncBookmarks("default")).toBe(false);
    expect(iconReads).toBe(1);
    expect(changed).toHaveLength(1);
  });

  test("an imported bookmark edited here goes back to Chrome's at the next sync", () => {
    syncer.apply({ default: "Default" });
    const places = book.of(undefined);
    places.renameBookmark(places.bookmarks()[0]?.id ?? "", "Renamed");
    expect(titles(places.bookmarks())).toEqual(["Renamed"]);
    chrome.Default = [
      { title: "Docs", url: "https://docs.example.com/" },
      { title: "More", url: "https://more.example.com/" },
    ];
    syncer.syncBookmarks("default");
    expect(titles(places.bookmarks())).toEqual(["Docs", "More"]);
  });

  test("links a browser profile to its own Chrome profile", () => {
    chrome["Profile 1"] = [{ title: "Work", url: "https://work.example.com/" }];
    syncer.apply({ default: "Default", work0001: "Profile 1" });
    expect(titles(book.of("work0001").bookmarks())).toEqual(["Work"]);
    expect(titles(book.of(undefined).bookmarks())).toEqual(["Docs"]);
  });

  test("unlinking stops the watch and keeps what was imported", () => {
    syncer.apply({ default: "Default" });
    syncer.apply({});
    expect(watchers.size).toBe(0);
    expect(syncer.syncBookmarks("default")).toBe(false);
    expect(titles(book.of(undefined).bookmarks())).toEqual(["Docs"]);
    const places = book.of(undefined);
    places.renameBookmark(places.bookmarks()[0]?.id ?? "", "Kept");
    places.importBookmarks([{ title: "Docs", url: "https://docs.example.com/" }]);
    expect(titles(places.bookmarks())).toContain("Kept");
  });

  test("a Chrome profile that is not there is skipped", () => {
    syncer.apply({ default: "Profile 9" });
    expect(watchers.size).toBe(0);
    expect(changed).toEqual([]);
  });
});
