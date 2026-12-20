import path from "node:path";
import { ipcContract } from "../../../shared/ipc/contract";
import { ipcErr, ipcOk } from "../../../shared/ipc/result";
import { register, validateArgs } from "../../infra/ipc-router/index";
import {
  chromeDataDir,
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

export interface BrowserPlacesDeps {
  readonly userData: string;
  readonly dataDir?: () => string | null;
  readonly open?: OpenHistoryDb;
}

export function registerBrowserPlacesChannel(deps: BrowserPlacesDeps): BrowserPlaces {
  const places = new BrowserPlaces(path.join(deps.userData, "browser-places.json"));
  const dataDir = deps.dataDir ?? (() => chromeDataDir());
  const open = deps.open ?? openWithBetterSqlite;

  register("browserPlaces", {
    call: {
      search: (args: unknown) => {
        const { query } = validateArgs(c.search.args, args);
        return ipcOk(places.search(query));
      },
      counts: () => ipcOk(places.counts()),
      clear: () => {
        places.clear();
        return ipcOk(undefined);
      },
      chromeProfiles: () => ipcOk(listChromeProfiles(dataDir())),
      importChrome: (args: unknown) => {
        const { profile } = validateArgs(c.importChrome.args, args);
        const dir = dataDir();
        if (!dir || !listChromeProfiles(dir).some((known) => known.id === profile)) {
          return ipcErr("not-found", "Chrome profile was not found");
        }
        try {
          const found = readChromeProfile(dir, profile, path.join(deps.userData, "scratch"), open);
          return ipcOk(places.add(found));
        } catch (error) {
          return ipcErr("internal", error instanceof Error ? error.message : String(error));
        }
      },
    },
    listen: {},
  });
  return places;
}
