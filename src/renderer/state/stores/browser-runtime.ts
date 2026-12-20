import { create } from "zustand";
import type { ListenArg } from "@/ipc/types";

export interface BrowserRuntimeState {
  currentUrl: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  loadFailure: ListenArg<"browser", "loadFailureChanged">["failure"];
  snapshot: string | null;
  devtoolsOpen: boolean;
  faviconUrl: string | null;
  urlFocusToken: number;
  findToken: number;
  historyToken: number;
  found: { matches: number; active: number } | null;
  zoomPercent: number;
  login: ListenArg<"browser", "loginRequested">["request"];
}

type BrowserRuntimeMap = Map<string, BrowserRuntimeState>;

const DEFAULT_RUNTIME: BrowserRuntimeState = {
  currentUrl: "",
  title: "",
  canGoBack: false,
  canGoForward: false,
  isLoading: false,
  loadFailure: null,
  snapshot: null,
  devtoolsOpen: false,
  faviconUrl: null,
  urlFocusToken: 0,
  findToken: 0,
  historyToken: 0,
  found: null,
  zoomPercent: 100,
  login: null,
};

interface BrowserRuntimeStore {
  runtimes: BrowserRuntimeMap;

  setRuntime(tabId: string, partial: Partial<BrowserRuntimeState>): void;

  removeRuntime(tabId: string): void;

  requestUrlFocus(tabId: string): void;

  requestFind(tabId: string): void;
  requestHistory(tabId: string): void;
}

export const useBrowserRuntimeStore = create<BrowserRuntimeStore>((set, get) => ({
  runtimes: new Map(),

  setRuntime(tabId, partial) {
    set((state) => {
      const existing = state.runtimes.get(tabId) ?? { ...DEFAULT_RUNTIME };
      const next = new Map(state.runtimes);
      next.set(tabId, { ...existing, ...partial });
      return { runtimes: next };
    });
  },

  removeRuntime(tabId) {
    const { runtimes } = get();
    if (!runtimes.has(tabId)) return;
    set((state) => {
      const next = new Map(state.runtimes);
      next.delete(tabId);
      return { runtimes: next };
    });
  },

  requestFind(tabId) {
    const current = get().runtimes.get(tabId)?.findToken ?? 0;
    get().setRuntime(tabId, { findToken: current + 1 });
  },

  requestHistory(tabId) {
    const current = get().runtimes.get(tabId)?.historyToken ?? 0;
    get().setRuntime(tabId, { historyToken: current + 1 });
  },

  requestUrlFocus(tabId) {
    const current = get().runtimes.get(tabId)?.urlFocusToken ?? 0;
    get().setRuntime(tabId, { urlFocusToken: current + 1 });
  },
}));

export function getRuntime(tabId: string): BrowserRuntimeState | undefined {
  return useBrowserRuntimeStore.getState().runtimes.get(tabId);
}
