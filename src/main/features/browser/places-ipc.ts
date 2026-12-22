import path from "node:path";
import { type CookiesSetDetails, shell } from "electron";
import type { ChromeSync } from "../../../shared/browser/chrome-sync";
import { BROWSER_PARTITION } from "../../../shared/browser/partition";
import { profileIdOf, profilePartition } from "../../../shared/browser/profiles";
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
  chromeBookmarkIcons,
  chromeDataDir,
  chromeProfileDir,
  countBookmarkDrafts,
  isChromeFolderBlocked,
  listChromeProfiles,
  type OpenHistoryDb,
  readChromeBookmarks,
  readChromeHistory,
  readChromeProfile,
} from "./chrome-import";
import { ChromeSyncer } from "./chrome-sync";
import { PlacesBook } from "./places-book";

const FILES_AND_FOLDERS_SETTINGS =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders";

const c = ipcContract.browserPlaces.call;

export const openWithBetterSqlite: OpenHistoryDb = (file) => {
  const BetterSQLite = require("better-sqlite3");
  return new BetterSQLite(file, { readonly: true, fileMustExist: true });
};

export interface SignInStore {
  set(details: CookiesSetDetails): Promise<void>;
  flushStore(): Promise<void>;
}

export interface BrowserPlacesDeps {
  readonly userData: string;
  readonly chromeSync?: () => ChromeSync;
  readonly signIns: (partition: string) => SignInStore;
  readonly platform?: NodeJS.Platform;
  readonly dataDir?: () => string | null;
  readonly open?: OpenHistoryDb;
  readonly safeStorage?: () => Promise<string>;
}

let recorder: PlacesBook | null = null;

function profileOf(partition: string): string | undefined {
  return profileIdOf(partition) ?? undefined;
}

function bookmarksChanged(profile: string | undefined): void {
  broadcast("browserPlaces", "bookmarksChanged", profile ? { profile } : {});
}

export function noteBrowserVisit(partition: string, url: string, title: string): void {
  recorder?.of(profileOf(partition)).visit(url, title);
}

export function noteBrowserTitle(partition: string, url: string, title: string): void {
  recorder?.of(profileOf(partition)).retitle(url, title);
}

export function noteBrowserIcon(partition: string, url: string, icon: string | undefined): void {
  const profile = profileOf(partition);
  if (icon && recorder?.of(profile).learnIcon(url, icon)) bookmarksChanged(profile);
}

export function flushBrowserPlaces(): void {
  recorder?.flush();
}

export function forgetBrowserPlaces(profile: string): void {
  recorder?.forget(profile);
}

export function registerBrowserPlacesChannel(deps: BrowserPlacesDeps): PlacesBook {
  const book = new PlacesBook(deps.userData);
  recorder = book;
  const dataDir = deps.dataDir ?? (() => chromeDataDir());
  const open = deps.open ?? openWithBetterSqlite;
  const scratch = path.join(deps.userData, "scratch");
  const signInsAvailable = (deps.platform ?? process.platform) === "darwin";
  const profileDir = (profile: string): string | null => {
    const dir = dataDir();
    if (!dir || !listChromeProfiles(dir).some((known) => known.id === profile)) return null;
    return chromeProfileDir(dir, profile);
  };

  const syncer = new ChromeSyncer({
    book,
    profileDir,
    bookmarks: (chromeProfile) => readChromeBookmarks(profileDir(chromeProfile) ?? ""),
    withIcons: (chromeProfile, drafts) =>
      chromeBookmarkIcons(profileDir(chromeProfile) ?? "", scratch, open, drafts),
    visits: (chromeProfile) => readChromeHistory(profileDir(chromeProfile) ?? "", scratch, open),
    changed: bookmarksChanged,
  });
  const applySync = () => syncer.apply(deps.chromeSync?.() ?? {});
  setImmediate(applySync);

  register("browserPlaces", {
    call: {
      chromeSyncChanged: () => {
        applySync();
        return ipcOk(undefined);
      },
      search: (args: unknown) => {
        const { query, profile } = validateArgs(c.search.args, args);
        return ipcOk(book.of(profile).search(query));
      },
      counts: (args: unknown) => {
        const { profile } = validateArgs(c.counts.args, args);
        return ipcOk(book.of(profile).counts());
      },
      clear: (args: unknown) => {
        const { profile } = validateArgs(c.clear.args, args);
        book.of(profile).clear();
        bookmarksChanged(profile);
        return ipcOk(undefined);
      },
      chromeProfiles: () => ipcOk(listChromeProfiles(dataDir())),
      chromeBlocked: () => ipcOk(isChromeFolderBlocked(dataDir())),
      openChromeAccessSettings: async () => {
        if (process.platform === "darwin") await shell.openExternal(FILES_AND_FOLDERS_SETTINGS);
        return ipcOk(undefined);
      },
      importChrome: (args: unknown) => {
        const { profile, into } = validateArgs(c.importChrome.args, args);
        const dir = dataDir();
        if (!dir || profileDir(profile) === null) {
          return ipcErr("not-found", "Chrome profile was not found");
        }
        try {
          const found = readChromeProfile(dir, profile, scratch, open);
          const places = book.of(into);
          const { visits } = places.add(found.visits);
          places.importBookmarks(found.bookmarks);
          bookmarksChanged(into);
          return ipcOk({ bookmarks: countBookmarkDrafts(found.bookmarks), visits });
        } catch (error) {
          return ipcErr("internal", error instanceof Error ? error.message : String(error));
        }
      },
      bookmarks: (args: unknown) => {
        const { profile } = validateArgs(c.bookmarks.args, args);
        return ipcOk(book.of(profile).bookmarks());
      },
      setBookmarked: (args: unknown) => {
        const { url, title, on, icon, profile } = validateArgs(c.setBookmarked.args, args);
        if (book.of(profile).setBookmarked(url, title, on, icon)) bookmarksChanged(profile);
        return ipcOk(undefined);
      },
      removeBookmark: (args: unknown) => {
        const { id, profile } = validateArgs(c.removeBookmark.args, args);
        if (book.of(profile).removeBookmark(id)) bookmarksChanged(profile);
        return ipcOk(undefined);
      },
      renameBookmark: (args: unknown) => {
        const { id, title, profile } = validateArgs(c.renameBookmark.args, args);
        if (book.of(profile).renameBookmark(id, title)) bookmarksChanged(profile);
        return ipcOk(undefined);
      },
      addBookmarkFolder: (args: unknown) => {
        const { title, parentId, profile } = validateArgs(c.addBookmarkFolder.args, args);
        if (book.of(profile).addBookmarkFolder(title, parentId) !== null) bookmarksChanged(profile);
        return ipcOk(undefined);
      },
      moveBookmark: (args: unknown) => {
        const { id, parentId, beforeId, profile } = validateArgs(c.moveBookmark.args, args);
        if (book.of(profile).moveBookmark(id, parentId, beforeId)) bookmarksChanged(profile);
        return ipcOk(undefined);
      },
      history: (args: unknown) => {
        const { query, profile } = validateArgs(c.history.args, args);
        return ipcOk(book.of(profile).history(query));
      },
      removeVisit: (args: unknown) => {
        const { url, profile } = validateArgs(c.removeVisit.args, args);
        book.of(profile).removeVisit(url);
        return ipcOk(undefined);
      },
      clearVisits: (args: unknown) => {
        const { since, profile } = validateArgs(c.clearVisits.args, args);
        book.of(profile).clearVisits(since);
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
  return book;
}
