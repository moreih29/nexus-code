import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  chromeDataDir,
  isChromeFolderBlocked,
  listChromeProfiles,
  type OpenHistoryDb,
  readChromeProfile,
} from "../../../../../src/main/features/browser/chrome-import";
import { BrowserPlaces } from "../../../../../src/main/features/browser/places";

const open: OpenHistoryDb = (file) => new Database(file, { readonly: true });
const CHROME_2024 = (Date.UTC(2024, 0, 1) + 11_644_473_600_000) * 1000;

let root: string;
let dataDir: string;

function writeProfile(id: string, withHistory = true): void {
  const dir = path.join(dataDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "Bookmarks"),
    JSON.stringify({
      roots: {
        bookmark_bar: {
          type: "folder",
          children: [
            { type: "url", name: "Docs", url: "https://docs.example.com/start" },
            { type: "url", name: "Script", url: "javascript:alert(1)" },
            {
              type: "folder",
              name: "Work",
              children: [{ type: "url", name: "Deep", url: "https://deep.example.com/" }],
            },
          ],
        },
        other: {
          type: "folder",
          name: "Other bookmarks",
          children: [{ type: "url", name: "Later", url: "https://later.example.com/" }],
        },
        synced: { type: "folder", name: "Mobile bookmarks", children: [] },
      },
    }),
  );
  if (!withHistory) return;
  const db = new Database(path.join(dir, "History"));
  db.exec(
    "CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, typed_count INTEGER, last_visit_time INTEGER, hidden INTEGER)",
  );
  const add = db.prepare(
    "INSERT INTO urls(url, title, visit_count, typed_count, last_visit_time, hidden) VALUES (?, ?, ?, 0, ?, ?)",
  );
  add.run("https://news.example.com/today", "News", 12, CHROME_2024, 0);
  add.run("https://docs.example.com/start", "Docs start", 3, CHROME_2024, 0);
  add.run("https://hidden.example.com/", "Hidden", 1, CHROME_2024, 1);
  add.run("chrome://settings/", "Settings", 9, CHROME_2024, 0);
  db.close();
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-import-"));
  dataDir = path.join(root, "Chrome");
  fs.mkdirSync(dataDir, { recursive: true });
});

afterEach(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch (error) {
    if (process.platform !== "win32") throw error;
  }
});

describe("chrome data folder", () => {
  test("is where Chrome keeps it on each system", () => {
    expect(chromeDataDir("darwin", {}, "/Users/u")).toBe(
      path.join("/Users/u", "Library", "Application Support", "Google", "Chrome"),
    );
    expect(chromeDataDir("win32", { LOCALAPPDATA: "C:\\L" }, "C:\\u")).toBe(
      path.join("C:\\L", "Google", "Chrome", "User Data"),
    );
    expect(chromeDataDir("win32", {}, "C:\\u")).toBeNull();
    expect(chromeDataDir("darwin", { NEXUS_CHROME_DATA_DIR: "/elsewhere" }, "/Users/u")).toBe(
      "/elsewhere",
    );
    expect(chromeDataDir("linux", {}, "/home/u")).toBe(
      path.join("/home/u", ".config", "google-chrome"),
    );
  });
});

describe("chrome profiles", () => {
  test("lists profile folders that hold bookmarks or history, by the name Chrome shows", () => {
    writeProfile("Default");
    writeProfile("Profile 2", false);
    fs.mkdirSync(path.join(dataDir, "Profile 3"));
    fs.mkdirSync(path.join(dataDir, "System Profile"));
    fs.writeFileSync(path.join(dataDir, "System Profile", "Bookmarks"), "{}");
    fs.writeFileSync(
      path.join(dataDir, "Local State"),
      JSON.stringify({ profile: { info_cache: { "Profile 2": { name: "Work" } } } }),
    );
    expect(listChromeProfiles(dataDir)).toEqual([
      { id: "Default", name: "Default" },
      { id: "Profile 2", name: "Work" },
    ]);
  });

  test("a folder the system will not let the app read is told apart from no Chrome", () => {
    expect(isChromeFolderBlocked(null)).toBe(false);
    expect(isChromeFolderBlocked(path.join(root, "none"))).toBe(false);
    expect(isChromeFolderBlocked(dataDir)).toBe(false);
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    fs.chmodSync(dataDir, 0o000);
    try {
      expect(isChromeFolderBlocked(dataDir)).toBe(true);
      expect(listChromeProfiles(dataDir)).toEqual([]);
    } finally {
      fs.chmodSync(dataDir, 0o700);
    }
  });

  test("is empty without Chrome", () => {
    expect(listChromeProfiles(path.join(root, "none"))).toEqual([]);
    expect(listChromeProfiles(null)).toEqual([]);
  });
});

describe("chrome import", () => {
  test("reads the bookmark bar as it is laid out and shown history, and leaves no copy of the history file", () => {
    writeProfile("Default");
    const scratch = path.join(root, "scratch");
    const found = readChromeProfile(dataDir, "Default", scratch, open);
    expect(found.bookmarks).toEqual([
      { title: "Docs", url: "https://docs.example.com/start" },
      { title: "Work", children: [{ title: "Deep", url: "https://deep.example.com/" }] },
      {
        title: "Other bookmarks",
        offBar: true,
        children: [{ title: "Later", url: "https://later.example.com/" }],
      },
    ]);
    expect(found.visits.map((place) => place.url).sort()).toEqual([
      "https://docs.example.com/start",
      "https://news.example.com/today",
    ]);
    const news = found.visits.find((place) => place.url === "https://news.example.com/today")!;
    expect(news.visits).toBe(12);
    expect(news.lastVisit).toBe(Date.UTC(2024, 0, 1));
    if (process.platform !== "win32") expect(fs.readdirSync(scratch)).toEqual([]);
  });

  test("removes a copy of the history file an earlier import could not", () => {
    writeProfile("Default");
    const scratch = path.join(root, "scratch");
    fs.mkdirSync(scratch);
    fs.writeFileSync(path.join(scratch, "chrome-history-1-2.db"), "left");
    fs.writeFileSync(path.join(scratch, "other.txt"), "kept");
    readChromeProfile(dataDir, "Default", scratch, open);
    expect(fs.readdirSync(scratch)).toContain("other.txt");
    expect(fs.readdirSync(scratch)).not.toContain("chrome-history-1-2.db");
  });

  test("brings each bookmark's icon, the size nearest the one drawn, and only PNG ones", () => {
    writeProfile("Default");
    const png = (fill: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, fill]);
    const db = new Database(path.join(dataDir, "Default", "Favicons"));
    db.exec(
      "CREATE TABLE icon_mapping(page_url TEXT, icon_id INTEGER); CREATE TABLE favicon_bitmaps(icon_id INTEGER, image_data BLOB, width INTEGER)",
    );
    const map = db.prepare("INSERT INTO icon_mapping VALUES (?, ?)");
    const bitmap = db.prepare("INSERT INTO favicon_bitmaps VALUES (?, ?, ?)");
    map.run("https://docs.example.com/start", 1);
    map.run("https://deep.example.com/", 2);
    map.run("https://unrelated.example.com/", 1);
    bitmap.run(1, png(16), 16);
    bitmap.run(1, png(32), 32);
    bitmap.run(1, png(64), 64);
    bitmap.run(2, Buffer.from("GIF89a"), 32);
    db.close();
    const found = readChromeProfile(dataDir, "Default", path.join(root, "scratch"), open);
    expect(found.bookmarks[0]).toEqual({
      title: "Docs",
      url: "https://docs.example.com/start",
      icon: `data:image/png;base64,${png(32).toString("base64")}`,
    });
    expect(found.bookmarks[1]).toEqual({
      title: "Work",
      children: [{ title: "Deep", url: "https://deep.example.com/" }],
    });
    const places = new BrowserPlaces(path.join(root, "places.json"));
    places.importBookmarks(found.bookmarks);
    const kept = new BrowserPlaces(path.join(root, "places.json")).bookmarks();
    expect(kept[0]?.icon).toBe(found.bookmarks[0]?.icon);
  });

  test("refuses a profile name that is a path", () => {
    expect(() => readChromeProfile(dataDir, "../Default", root, open)).toThrow();
  });

  test("reads the bookmarks Chrome keeps for the signed-in account with the ones on this device", () => {
    writeProfile("Default");
    fs.writeFileSync(
      path.join(dataDir, "Default", "AccountBookmarks"),
      JSON.stringify({
        roots: {
          bookmark_bar: {
            type: "folder",
            children: [{ type: "url", name: "Team", url: "https://team.example.com/" }],
          },
          other: {
            type: "folder",
            name: "Other bookmarks",
            children: [{ type: "url", name: "Wiki", url: "https://wiki.example.com/" }],
          },
        },
      }),
    );
    const found = readChromeProfile(dataDir, "Default", path.join(root, "scratch"), open);
    expect(found.bookmarks).toEqual([
      { title: "Team", url: "https://team.example.com/" },
      { title: "Docs", url: "https://docs.example.com/start" },
      { title: "Work", children: [{ title: "Deep", url: "https://deep.example.com/" }] },
      {
        title: "Other bookmarks",
        offBar: true,
        children: [
          { title: "Wiki", url: "https://wiki.example.com/" },
          { title: "Later", url: "https://later.example.com/" },
        ],
      },
    ]);
  });

  test("lists a profile whose bookmarks are only the account's", () => {
    fs.mkdirSync(path.join(dataDir, "Profile 3"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "Profile 3", "AccountBookmarks"), "{}");
    expect(listChromeProfiles(dataDir).map((profile) => profile.id)).toEqual(["Profile 3"]);
  });

  test("a profile with bookmarks only imports those", () => {
    writeProfile("Profile 2", false);
    const found = readChromeProfile(dataDir, "Profile 2", root, open);
    expect(found.visits).toEqual([]);
    expect(found.bookmarks).toHaveLength(3);
  });
});

describe("browser places", () => {
  test("keeps what was imported, a bookmark over a visit, across restarts", () => {
    writeProfile("Default");
    const file = path.join(root, "store", "places.json");
    const places = new BrowserPlaces(file);
    const found = readChromeProfile(dataDir, "Default", root, open);
    places.add(found.visits);
    places.importBookmarks(found.bookmarks);
    expect(places.counts()).toEqual({ bookmarks: 3, visits: 1 });
    const again = new BrowserPlaces(file);
    expect(again.counts()).toEqual({ bookmarks: 3, visits: 1 });
    expect(again.bookmarks().map((bookmark) => bookmark.title)).toEqual(["Docs", "Work"]);
    expect(again.search("later")[0]?.kind).toBe("bookmark");
    expect(again.setBookmarked("https://later.example.com/", "Later", true)).toBe(true);
    expect(again.bookmarks().map((bookmark) => bookmark.title)).toEqual(["Docs", "Work", "Later"]);
    expect(again.setBookmarked("https://later.example.com/", "", false)).toBe(true);
    expect(again.search("later")).toEqual([]);
    expect(again.search("docs")[0]).toEqual({
      url: "https://docs.example.com/start",
      title: "Docs",
      kind: "bookmark",
    });
    again.clear();
    expect(new BrowserPlaces(file).counts()).toEqual({ bookmarks: 0, visits: 0 });
    expect(new BrowserPlaces(file).bookmarks()).toEqual([]);
  });

  test("importing again replaces what was imported and keeps bookmarks added here", () => {
    writeProfile("Default");
    const places = new BrowserPlaces(path.join(root, "places.json"));
    const found = readChromeProfile(dataDir, "Default", root, open);
    places.importBookmarks(found.bookmarks);
    expect(places.setBookmarked("https://mine.example.com/", "Mine", true)).toBe(true);
    places.importBookmarks(found.bookmarks);
    expect(places.bookmarks().map((bookmark) => bookmark.title)).toEqual(["Mine", "Docs", "Work"]);
  });

  test("adds and removes a bookmark, leaving a visited page as a visit", () => {
    const places = new BrowserPlaces(path.join(root, "places.json"));
    const now = Date.UTC(2024, 0, 2);
    places.visit("https://seen.example.com/", "Seen", now);
    places.visit("https://seen.example.com/", "", now + 1);
    expect(places.setBookmarked("https://seen.example.com/", "Seen", true)).toBe(true);
    expect(places.setBookmarked("https://seen.example.com/", "Seen", true)).toBe(false);
    expect(places.setBookmarked("https://new.example.com/", "New", true)).toBe(true);
    expect(places.setBookmarked("javascript:alert(1)", "No", true)).toBe(false);
    expect(places.counts()).toEqual({ bookmarks: 2, visits: 0 });
    expect(places.setBookmarked("https://seen.example.com/", "", false)).toBe(true);
    const [left] = places.bookmarks();
    expect(places.removeBookmark(left!.id)).toBe(true);
    expect(places.removeBookmark(left!.id)).toBe(false);
    expect(places.bookmarks()).toEqual([]);
    expect(places.counts()).toEqual({ bookmarks: 0, visits: 1 });
    expect(places.search("seen", now)).toEqual([
      { url: "https://seen.example.com/", title: "Seen", kind: "visit" },
    ]);
  });

  test("a bookmark keeps the icon it was added with and learns one from a visit", () => {
    const places = new BrowserPlaces(path.join(root, "places.json"));
    const icon = "https://seen.example.com/favicon.ico";
    places.setBookmarked("https://seen.example.com/", "Seen", true, icon);
    places.setBookmarked("https://bare.example.com/", "Bare", true, "javascript:alert(1)");
    expect(places.bookmarks().map((bookmark) => bookmark.icon)).toEqual([icon, undefined]);
    expect(places.learnIcon("https://bare.example.com/", "https://bare.example.com/i.png")).toBe(
      true,
    );
    expect(places.learnIcon("https://bare.example.com/", "https://bare.example.com/i.png")).toBe(
      false,
    );
    expect(places.learnIcon("https://none.example.com/", icon)).toBe(false);
    expect(places.bookmarks()[1]?.icon).toBe("https://bare.example.com/i.png");
  });

  test("removing a folder removes the bookmarks in it", () => {
    writeProfile("Default");
    const places = new BrowserPlaces(path.join(root, "places.json"));
    places.importBookmarks(readChromeProfile(dataDir, "Default", root, open).bookmarks);
    const folder = places.bookmarks().find((bookmark) => bookmark.title === "Work")!;
    places.removeBookmark(folder.id);
    expect(places.search("deep")).toEqual([]);
    expect(places.counts()).toEqual({ bookmarks: 2, visits: 0 });
  });

  test("a visit is written after a moment, or at once when flushed", () => {
    const file = path.join(root, "places.json");
    const places = new BrowserPlaces(file);
    places.visit("https://seen.example.com/", "Seen");
    expect(fs.existsSync(file)).toBe(false);
    places.flush();
    expect(new BrowserPlaces(file).counts()).toEqual({ bookmarks: 0, visits: 1 });
    places.retitle("https://seen.example.com/", "Seen again");
    places.flush();
    expect(new BrowserPlaces(file).search("seen")[0]?.title).toBe("Seen again");
  });

  test("suggests by address or title, every word needed, address starts first", () => {
    const places = new BrowserPlaces(path.join(root, "places.json"));
    const now = Date.UTC(2024, 0, 2);
    places.add([
      { url: "https://example.com/news", title: "Daily", kind: "visit", visits: 2, lastVisit: now },
      { url: "https://news.example.com/", title: "News", kind: "visit", visits: 2, lastVisit: now },
      {
        url: "https://other.example.com/",
        title: "Other",
        kind: "visit",
        visits: 50,
        lastVisit: now,
      },
    ]);
    expect(places.search("news", now).map((place) => place.url)).toEqual([
      "https://news.example.com/",
      "https://example.com/news",
    ]);
    expect(places.search("example daily", now).map((place) => place.url)).toEqual([
      "https://example.com/news",
    ]);
    expect(places.search("   ", now)).toEqual([]);
    expect(places.search("nothing", now)).toEqual([]);
  });
});
