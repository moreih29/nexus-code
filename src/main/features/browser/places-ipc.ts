import path from "node:path";
import type { CookiesSetDetails } from "electron";
import { BROWSER_PARTITION } from "../../../shared/browser/partition";
import { profilePartition } from "../../../shared/browser/profiles";
import { ipcContract } from "../../../shared/ipc/contract";
import { ipcErr, ipcOk } from "../../../shared/ipc/result";
import { broadcast, register, validateArgs } from "../../infra/ipc-router/index";
import {
  chromeCookieKey,
  chromeCookiesFile,
  KeychainRefusedError,
  readChromeCookies,
  readChromeSafeStorage,
} from "./chrome-cookies";
import {
  chromeDataDir,
  chromeProfileDir,
  countBookmarkDrafts,
  isChromeFolderBlocked,
  listChromeProfiles,
  type OpenHistoryDb,
  readChromeProfile,
} from "./chrome-import";
import { BrowserPlaces } from "./places";

const c = ipcContract.browserPlaces.call;

const openWithBetterSqlite: OpenHistoryDb = (file) => {
  const BetterSQLite = require("better-sqlite3");
  return new BetterSQLite(file, { readonly: true, fileMustExist: true });
};

export interface SignInStore {
  set(details: CookiesSetDetails): Promise<void>;
  flushStore(): Promise<void>;
}

export interface BrowserPlacesDeps {
  readonly userData: string;
  readonly signIns: (partition: string) => SignInStore;
  readonly platform?: NodeJS.Platform;
  readonly dataDir?: () => string | null;
  readonly open?: OpenHistoryDb;
  readonly safeStorage?: () => Promise<string>;
}

let recorder: BrowserPlaces | null = null;

export function noteBrowserVisit(url: string, title: string): void {
  recorder?.visit(url, title);
}

export function noteBrowserTitle(url: string, title: string): void {
  recorder?.retitle(url, title);
}

export function noteBrowserIcon(url: string, icon: string | undefined): void {
  if (icon && recorder?.learnIcon(url, icon)) broadcast("browserPlaces", "bookmarksChanged", {});
}

export function flushBrowserPlaces(): void {
  recorder?.flush();
}

export function registerBrowserPlacesChannel(deps: BrowserPlacesDeps): BrowserPlaces {
  const places = new BrowserPlaces(path.join(deps.userData, "browser-places.json"));
  recorder = places;
  const dataDir = deps.dataDir ?? (() => chromeDataDir());
  const open = deps.open ?? openWithBetterSqlite;
  const scratch = path.join(deps.userData, "scratch");
  const signInsAvailable = (deps.platform ?? process.platform) === "darwin";
  const bookmarksChanged = () => broadcast("browserPlaces", "bookmarksChanged", {});
  const profileDir = (profile: string): string | null => {
    const dir = dataDir();
    if (!dir || !listChromeProfiles(dir).some((known) => known.id === profile)) return null;
    return chromeProfileDir(dir, profile);
  };

  register("browserPlaces", {
    call: {
      search: (args: unknown) => {
        const { query } = validateArgs(c.search.args, args);
        return ipcOk(places.search(query));
      },
      counts: () => ipcOk(places.counts()),
      clear: () => {
        places.clear();
        bookmarksChanged();
        return ipcOk(undefined);
      },
      chromeProfiles: () => ipcOk(listChromeProfiles(dataDir())),
      chromeBlocked: () => ipcOk(isChromeFolderBlocked(dataDir())),
      importChrome: (args: unknown) => {
        const { profile } = validateArgs(c.importChrome.args, args);
        const dir = dataDir();
        if (!dir || profileDir(profile) === null) {
          return ipcErr("not-found", "Chrome profile was not found");
        }
        try {
          const found = readChromeProfile(dir, profile, scratch, open);
          const { visits } = places.add(found.visits);
          places.importBookmarks(found.bookmarks);
          bookmarksChanged();
          return ipcOk({ bookmarks: countBookmarkDrafts(found.bookmarks), visits });
        } catch (error) {
          return ipcErr("internal", error instanceof Error ? error.message : String(error));
        }
      },
      bookmarks: () => ipcOk(places.bookmarks()),
      setBookmarked: (args: unknown) => {
        const { url, title, on, icon } = validateArgs(c.setBookmarked.args, args);
        if (places.setBookmarked(url, title, on, icon)) bookmarksChanged();
        return ipcOk(undefined);
      },
      removeBookmark: (args: unknown) => {
        const { id } = validateArgs(c.removeBookmark.args, args);
        if (places.removeBookmark(id)) bookmarksChanged();
        return ipcOk(undefined);
      },
      renameBookmark: (args: unknown) => {
        const { id, title } = validateArgs(c.renameBookmark.args, args);
        if (places.renameBookmark(id, title)) bookmarksChanged();
        return ipcOk(undefined);
      },
      addBookmarkFolder: (args: unknown) => {
        const { title, parentId } = validateArgs(c.addBookmarkFolder.args, args);
        if (places.addBookmarkFolder(title, parentId) !== null) bookmarksChanged();
        return ipcOk(undefined);
      },
      moveBookmark: (args: unknown) => {
        const { id, parentId, beforeId } = validateArgs(c.moveBookmark.args, args);
        if (places.moveBookmark(id, parentId, beforeId)) bookmarksChanged();
        return ipcOk(undefined);
      },
      history: (args: unknown) => {
        const { query } = validateArgs(c.history.args, args);
        return ipcOk(places.history(query));
      },
      removeVisit: (args: unknown) => {
        const { url } = validateArgs(c.removeVisit.args, args);
        places.removeVisit(url);
        return ipcOk(undefined);
      },
      clearVisits: (args: unknown) => {
        const { since } = validateArgs(c.clearVisits.args, args);
        places.clearVisits(since);
        return ipcOk(undefined);
      },
      chromeSignInsAvailable: () => ipcOk(signInsAvailable),
      importChromeSignIns: async (args: unknown) => {
        const { profile, into } = validateArgs(c.importChromeSignIns.args, args);
        const dir = signInsAvailable ? profileDir(profile) : null;
        if (!dir || !chromeCookiesFile(dir)) {
          return ipcErr("not-found", "Chrome sign-ins were not found");
        }
        try {
          const secret = await (deps.safeStorage ?? readChromeSafeStorage)();
          const cookies = readChromeCookies(dir, scratch, open, chromeCookieKey(secret));
          const store = deps.signIns(into ? profilePartition(into) : BROWSER_PARTITION);
          const sites = new Set<string>();
          let kept = 0;
          for (const cookie of cookies) {
            await store.set(cookie).then(
              () => {
                kept++;
                sites.add(new URL(cookie.url).hostname.split(".").slice(-2).join("."));
              },
              () => {},
            );
          }
          await store.flushStore();
          return ipcOk({ cookies: kept, sites: sites.size });
        } catch (error) {
          if (error instanceof KeychainRefusedError) {
            return ipcErr("permission-denied", "Keychain access was not allowed");
          }
          return ipcErr("internal", error instanceof Error ? error.message : String(error));
        }
      },
    },
    listen: {
      bookmarksChanged: {},
    },
  });
  return places;
}
