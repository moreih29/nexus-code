import { create } from "zustand";
import type { HeadlessBrowser } from "../../../shared/cli/ui";

interface HeadlessBrowsersState {
  pages: readonly HeadlessBrowser[];
  setPages(pages: readonly HeadlessBrowser[]): void;
}

export const useHeadlessBrowsersStore = create<HeadlessBrowsersState>((set) => ({
  pages: [],
  setPages: (pages) => set({ pages }),
}));

export function headlessBrowsersOf(
  pages: readonly HeadlessBrowser[],
  workspaceId: string,
  tabId: string,
): readonly HeadlessBrowser[] {
  return pages.filter((page) => page.ownerWorkspaceId === workspaceId && page.ownerTabId === tabId);
}
