import { useCallback, useEffect, useRef } from "react";
import { type SearchOptions, type SearchRun, useSearchStore } from "../../../state/stores/search";

const DEBOUNCE_MS = 300;

export interface UseSearchDebounceResult {
  trigger: (value: string, opts: SearchOptions) => void;
  flush: (value: string, opts: SearchOptions) => void;
  cancel: () => void;
}

export function useSearchDebounce(workspaceId: string, run?: SearchRun): UseSearchDebounceResult {
  const startSearch = useSearchStore((s) => s.startSearch);
  const clearSearch = useSearchStore((s) => s.clearSearch);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => cancel, [cancel]);

  const trigger = useCallback(
    (value: string, opts: SearchOptions) => {
      cancel();
      if (!value) {
        clearSearch(workspaceId);
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        startSearch(workspaceId, value, opts, run);
      }, DEBOUNCE_MS);
    },
    [workspaceId, run, startSearch, clearSearch, cancel],
  );

  const flush = useCallback(
    (value: string, opts: SearchOptions) => {
      cancel();
      if (value) startSearch(workspaceId, value, opts, run);
    },
    [workspaceId, run, startSearch, cancel],
  );

  return { trigger, flush, cancel };
}
