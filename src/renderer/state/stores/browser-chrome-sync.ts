import { create } from "zustand";
import { ipcCallResult } from "@/ipc/client";
import { type ChromeSync, chromeSyncKey } from "../../../shared/browser/chrome-sync";

interface ChromeSyncState {
  sync: ChromeSync;
  hydrate(sync: ChromeSync | null | undefined): void;
  link(profile: string | null, chromeProfile: string | null): void;
}

export const useChromeSyncStore = create<ChromeSyncState>((set, get) => ({
  sync: {},
  hydrate(sync) {
    set({ sync: sync ?? {} });
  },
  link(profile, chromeProfile) {
    const key = chromeSyncKey(profile);
    const { [key]: _known, ...rest } = get().sync;
    const sync = chromeProfile === null ? rest : { ...rest, [key]: chromeProfile };
    set({ sync });
    void ipcCallResult("appState", "set", { browserChromeSync: sync }).then(() =>
      ipcCallResult("browserPlaces", "chromeSyncChanged", undefined),
    );
  },
}));
