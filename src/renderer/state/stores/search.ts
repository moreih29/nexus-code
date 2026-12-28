import { create } from "zustand";
import { peerOf } from "../../../shared/fs/peer-url";
import type {
  FileMatch,
  SearchComplete,
  SearchRange,
  TextSearchQuery,
} from "../../../shared/search/types";
import { ipcStream } from "../../ipc/client";
import { registerWorkspaceCleanup } from "../workspace-cleanup";

export type SearchStatus = "idle" | "running" | "done" | "error";

export interface FileGroup {
  relPath: string;
  matches: { range: SearchRange; preview: string; previewStart?: number }[];
  expanded: boolean;
}

export type SearchOptions = Omit<TextSearchQuery, "pattern" | "maxResults" | "maxFileSize">;

export const EMPTY_SEARCH_OPTIONS: SearchOptions = {
  isRegExp: false,
  isCaseSensitive: false,
  isWordMatch: false,
  includes: [],
  excludes: [],
};

export type SearchRun = (
  query: TextSearchQuery,
  context: { signal: AbortSignal; onProgress: (batch: FileMatch[]) => void },
) => Promise<SearchComplete>;

export class SearchFailure extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message);
  }
}

function runLocalSearch(workspaceId: string): SearchRun {
  return (query, { signal, onProgress }) => {
    const stream = ipcStream("fs", "searchText", { workspaceId, query }, { signal });
    stream.onProgress(onProgress);
    return stream.promise;
  };
}

export interface SearchSession {
  query: string;
  options: SearchOptions;
  results: FileGroup[];
  status: SearchStatus;
  limitHit: boolean;
  filesScanned: number;
  matchesFound: number;
  elapsedMs: number;
  errorMessage?: string;
  errorKind?: string;
}

interface SearchState {
  sessions: Map<string, SearchSession>;
  expandedDirsByWorkspace: Map<string, Set<string>>;
  startSearch: (
    workspaceId: string,
    query: string,
    options: SearchOptions,
    run?: SearchRun,
  ) => void;
  cancelSearch: (workspaceId: string) => void;
  clearSearch: (workspaceId: string) => void;
  toggleGroup: (workspaceId: string, relPath: string) => void;
  closeAllForWorkspace: (workspaceId: string) => void;
  closeAllForPeers: () => void;
  toggleExpandedDir: (workspaceId: string, relPath: string) => void;
}

const controllers = new Map<string, AbortController>();

export const useSearchStore = create<SearchState>((set, get) => {
  registerWorkspaceCleanup((id) => {
    get().closeAllForWorkspace(id);
  });

  function appendBatch(wsId: string, batch: FileMatch[]): void {
    const session = get().sessions.get(wsId);
    if (!session || session.status !== "running") return;

    const groups = new Map(session.results.map((group) => [group.relPath, group]));
    const changed = new Set<string>();
    let addedMatches = 0;
    for (const { relPath, matches } of batch) {
      let group = groups.get(relPath);
      if (!group || !changed.has(relPath)) {
        group = group
          ? { ...group, matches: [...group.matches] }
          : { relPath, matches: [], expanded: true };
        groups.set(relPath, group);
        changed.add(relPath);
      }
      for (const match of matches) group.matches.push(match);
      addedMatches += matches.length;
    }

    set((state) => {
      const cur = state.sessions.get(wsId);
      if (!cur || cur.status !== "running") return state;
      const next = new Map(state.sessions);
      next.set(wsId, {
        ...cur,
        results: Array.from(groups.values()),
        matchesFound: cur.matchesFound + addedMatches,
      });
      return { sessions: next };
    });
  }

  function finishSearch(wsId: string, ctrl: AbortController, complete: SearchComplete): void {
    if (controllers.get(wsId) !== ctrl) return;

    controllers.delete(wsId);

    set((state) => {
      const cur = state.sessions.get(wsId);
      if (!cur) return state;
      const next = new Map(state.sessions);
      next.set(wsId, {
        ...cur,
        status: "done",
        limitHit: complete.limitHit,
        filesScanned: complete.filesScanned,
        matchesFound: complete.matchesFound,
        elapsedMs: complete.elapsedMs,
      });
      return { sessions: next };
    });
  }

  function idleSearch(wsId: string, ctrl: AbortController): void {
    if (controllers.get(wsId) !== ctrl) return;

    controllers.delete(wsId);

    set((state) => {
      const cur = state.sessions.get(wsId);
      if (!cur || cur.status !== "running") return state;
      const next = new Map(state.sessions);
      next.set(wsId, { ...cur, status: "idle" });
      return { sessions: next };
    });
  }

  function failSearch(
    wsId: string,
    ctrl: AbortController,
    message: string,
    kind: string | undefined,
  ): void {
    if (controllers.get(wsId) !== ctrl) return;

    controllers.delete(wsId);

    set((state) => {
      const cur = state.sessions.get(wsId);
      if (!cur) return state;
      const next = new Map(state.sessions);
      next.set(wsId, { ...cur, status: "error", errorMessage: message, errorKind: kind });
      return { sessions: next };
    });
  }

  return {
    sessions: new Map(),
    expandedDirsByWorkspace: new Map(),

    toggleExpandedDir(wsId, relPath) {
      set((state) => {
        const cur = state.expandedDirsByWorkspace.get(wsId) ?? new Set<string>();
        const nextDirs = new Set(cur);
        if (nextDirs.has(relPath)) {
          nextDirs.delete(relPath);
        } else {
          nextDirs.add(relPath);
        }
        const map = new Map(state.expandedDirsByWorkspace);
        map.set(wsId, nextDirs);
        return { expandedDirsByWorkspace: map };
      });
    },

    startSearch(wsId, query, options, run = runLocalSearch(wsId)) {
      const prior = controllers.get(wsId);
      if (prior) {
        prior.abort();
        controllers.delete(wsId);
      }

      const ctrl = new AbortController();
      controllers.set(wsId, ctrl);

      set((state) => {
        const next = new Map(state.sessions);
        next.set(wsId, {
          query,
          options,
          results: [],
          status: "running",
          limitHit: false,
          filesScanned: 0,
          matchesFound: 0,
          elapsedMs: 0,
          errorMessage: undefined,
        });
        return { sessions: next };
      });

      const tsq = { pattern: query, ...options } as TextSearchQuery;
      run(tsq, {
        signal: ctrl.signal,
        onProgress: (batch) => {
          if (controllers.get(wsId) === ctrl) appendBatch(wsId, batch);
        },
      })
        .then((complete) => {
          finishSearch(wsId, ctrl, complete);
        })
        .catch((err: unknown) => {
          const errObj = err as { name?: string; message?: string };
          if (errObj?.name === "AbortError") {
            idleSearch(wsId, ctrl);
            return;
          }
          failSearch(
            wsId,
            ctrl,
            errObj?.message ?? String(err),
            err instanceof SearchFailure ? err.kind : undefined,
          );
        });
    },

    cancelSearch(wsId) {
      const ctrl = controllers.get(wsId);
      if (ctrl) {
        ctrl.abort();
        controllers.delete(wsId);
      }
      set((state) => {
        const cur = state.sessions.get(wsId);
        if (!cur || cur.status !== "running") return state;
        const next = new Map(state.sessions);
        next.set(wsId, { ...cur, status: "idle" });
        return { sessions: next };
      });
    },

    clearSearch(wsId) {
      const ctrl = controllers.get(wsId);
      if (ctrl) {
        ctrl.abort();
        controllers.delete(wsId);
      }
      set((state) => {
        if (!state.sessions.has(wsId)) return state;
        const next = new Map(state.sessions);
        next.delete(wsId);
        return { sessions: next };
      });
    },

    toggleGroup(wsId, relPath) {
      set((state) => {
        const session = state.sessions.get(wsId);
        if (!session) return state;
        const next = new Map(state.sessions);
        next.set(wsId, {
          ...session,
          results: session.results.map((g) =>
            g.relPath === relPath ? { ...g, expanded: !g.expanded } : g,
          ),
        });
        return { sessions: next };
      });
    },

    closeAllForPeers() {
      const { sessions, expandedDirsByWorkspace } = get();
      for (const id of new Set([...sessions.keys(), ...expandedDirsByWorkspace.keys()])) {
        if (peerOf(id)) get().closeAllForWorkspace(id);
      }
    },

    closeAllForWorkspace(wsId) {
      const ctrl = controllers.get(wsId);
      if (ctrl) {
        ctrl.abort();
        controllers.delete(wsId);
      }
      set((state) => {
        const nextSessions = new Map(state.sessions);
        nextSessions.delete(wsId);
        const nextExpandedDirs = new Map(state.expandedDirsByWorkspace);
        nextExpandedDirs.delete(wsId);
        if (!state.sessions.has(wsId) && !state.expandedDirsByWorkspace.has(wsId)) return state;
        return { sessions: nextSessions, expandedDirsByWorkspace: nextExpandedDirs };
      });
    },
  };
});

export function useSearchSession(workspaceId: string): SearchSession | undefined {
  return useSearchStore((s) => s.sessions.get(workspaceId));
}

const EMPTY_EXPANDED_DIRS: ReadonlySet<string> = Object.freeze(new Set<string>());

export function useSearchExpandedDirs(workspaceId: string): ReadonlySet<string> {
  return useSearchStore((s) => s.expandedDirsByWorkspace.get(workspaceId) ?? EMPTY_EXPANDED_DIRS);
}
