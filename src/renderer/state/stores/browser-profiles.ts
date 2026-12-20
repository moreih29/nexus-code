import { create } from "zustand";
import { ipcCallResult } from "@/ipc/client";
import {
  BROWSER_PROFILES_MAX,
  type BrowserProfile,
  newProfileId,
  profileIdOf,
  profileName,
} from "../../../shared/browser/profiles";
import { useChromeSyncStore } from "./browser-chrome-sync";

interface BrowserProfilesState {
  profiles: readonly BrowserProfile[];
  hydrate(profiles: readonly BrowserProfile[] | null | undefined): void;
  add(name: string): BrowserProfile | null;
  rename(id: string, name: string): void;
  remove(id: string): void;
}

function keep(profiles: readonly BrowserProfile[]): void {
  void ipcCallResult("appState", "set", { browserProfiles: [...profiles] });
}

export const useBrowserProfilesStore = create<BrowserProfilesState>((set, get) => ({
  profiles: [],
  hydrate(profiles) {
    set({ profiles: profiles ?? [] });
  },
  add(name) {
    const { profiles } = get();
    const named = profileName(name);
    if (!named || profiles.length >= BROWSER_PROFILES_MAX) return null;
    const profile = { id: newProfileId(profiles.map((known) => known.id)), name: named };
    const next = [...profiles, profile];
    set({ profiles: next });
    keep(next);
    return profile;
  },
  rename(id, name) {
    const named = profileName(name);
    if (!named) return;
    const next = get().profiles.map((known) =>
      known.id === id ? { ...known, name: named } : known,
    );
    set({ profiles: next });
    keep(next);
  },
  remove(id) {
    const next = get().profiles.filter((known) => known.id !== id);
    set({ profiles: next });
    keep(next);
    if (useChromeSyncStore.getState().sync[id]) useChromeSyncStore.getState().link(id, null);
  },
}));

export function useBrowserProfileName(partition: string): string | null {
  const id = profileIdOf(partition);
  return useBrowserProfilesStore((state) =>
    id === null ? null : (state.profiles.find((known) => known.id === id)?.name ?? null),
  );
}
