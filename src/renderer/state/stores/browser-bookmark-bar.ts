import { create } from "zustand";
import { ipcCallResult } from "@/ipc/client";

interface BookmarkBarState {
  hidden: boolean;
  hydrate(hidden: boolean | null | undefined): void;
  setHidden(hidden: boolean): void;
}

export const useBookmarkBarStore = create<BookmarkBarState>((set) => ({
  hidden: false,
  hydrate(hidden) {
    set({ hidden: hidden === true });
  },
  setHidden(hidden) {
    set({ hidden });
    void ipcCallResult("appState", "set", { browserBookmarkBarHidden: hidden });
  },
}));
