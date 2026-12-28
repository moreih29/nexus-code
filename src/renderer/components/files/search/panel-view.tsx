import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SearchRange } from "../../../../shared/search/types";
import type { ViewMode } from "../../../../shared/types/panel";
import {
  EMPTY_SEARCH_OPTIONS,
  type SearchOptions,
  type SearchRun,
  type SearchSession,
  useSearchExpandedDirs,
  useSearchSession,
  useSearchStore,
} from "../../../state/stores/search";
import { shouldHandleArrowDown } from "./arrow-down-handoff";
import { SearchFilterFields, type SearchFilterText } from "./filter-fields";
import { parseSearchFilters } from "./filters";
import { SearchInput } from "./input";
import { SearchResultsList } from "./results-list";
import { SearchFailedMessage, SearchIdleMessage, SearchNoResultsMessage } from "./state-messages";
import { SearchStatusHeader } from "./status-header";
import { useGlobalSearchHotkey } from "./use-global-search-hotkey";
import { useLoaderDelay } from "./use-loader-delay";
import { useSearchDebounce } from "./use-search-debounce";
import { validateRegexPattern } from "./validate-regex-pattern";

const MAX_QUERY_LENGTH = 1024;

type OptionToggle = keyof Pick<SearchOptions, "isCaseSensitive" | "isWordMatch" | "isRegExp">;

interface SearchCriteria {
  query: string;
  options: SearchOptions;
  filters: SearchFilterText;
}

export function SearchPanelView({
  searchId,
  run,
  available = true,
  errorText,
  canRetry = true,
  viewMode,
  onViewModeChange,
  onOpenMatch,
  focusRequest = 0,
}: {
  searchId: string;
  run?: SearchRun;
  available?: boolean;
  errorText: (session: SearchSession) => string;
  canRetry?: boolean;
  viewMode: ViewMode;
  onViewModeChange: (next: ViewMode) => void;
  onOpenMatch: (relPath: string, range: SearchRange) => void;
  focusRequest?: number;
}) {
  const { t } = useTranslation("files");
  const session = useSearchSession(searchId);
  const [criteria, setCriteria] = useState<SearchCriteria>(() => {
    const options = session?.options ?? EMPTY_SEARCH_OPTIONS;
    return {
      query: session?.query ?? "",
      options,
      filters: { include: options.includes.join(", "), exclude: options.excludes.join(", ") },
    };
  });
  const { query, options, filters } = criteria;
  const { cancelSearch, clearSearch, toggleGroup, toggleExpandedDir } = useSearchStore.getState();
  const expandedDirs = useSearchExpandedDirs(searchId);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const firstRowFocusRef = useRef<(() => void) | null>(null);
  const { trigger, flush, cancel } = useSearchDebounce(searchId, run);
  const showLoader = useLoaderDelay(session?.status);
  const pattern = validateRegexPattern(query, options.isRegExp);
  const invalidFilters =
    !parseSearchFilters(filters.include, false) || !parseSearchFilters(filters.exclude, true);
  useGlobalSearchHotkey(inputRef);

  useEffect(() => {
    if (focusRequest > 0) inputRef.current?.focus();
  }, [focusRequest]);

  const [liveText, setLiveText] = useState("");
  const previousStatus = useRef<string | undefined>(undefined);
  const matchCount = session?.matchesFound ?? 0;
  const fileCount = session?.results.length ?? 0;
  useEffect(() => {
    const status = session?.status;
    if (status === "done" && previousStatus.current === "running") {
      setLiveText(t("search.liveRegion.results", { count: matchCount, fileCount }));
    }
    previousStatus.current = status;
  }, [session?.status, matchCount, fileCount, t]);

  useEffect(() => {
    if (!available) cancel();
  }, [available, cancel]);

  function search(next: SearchCriteria, at: "pause" | "once") {
    if (!next.query) {
      cancel();
      clearSearch(searchId);
      return;
    }
    const includes = parseSearchFilters(next.filters.include, false);
    const excludes = parseSearchFilters(next.filters.exclude, true);
    const valid = validateRegexPattern(next.query, next.options.isRegExp).valid;
    if (!available || !valid || !includes || !excludes) {
      cancel();
      cancelSearch(searchId);
      return;
    }
    (at === "once" ? flush : trigger)(next.query, { ...next.options, includes, excludes });
  }

  function change(patch: Partial<SearchCriteria>, at: "pause" | "once") {
    const next = { ...criteria, ...patch };
    setCriteria(next);
    search(next, at);
  }

  function clear() {
    if (!query) {
      inputRef.current?.blur();
      return;
    }
    setCriteria({ ...criteria, query: "" });
    cancel();
    clearSearch(searchId);
  }

  const hasActiveQuery = query.length > 0 || !!session?.query;
  const hasResults = fileCount > 0;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveText}
      </div>

      <SearchInput
        inputRef={inputRef}
        value={query}
        maxLength={MAX_QUERY_LENGTH}
        options={options}
        regexError={pattern.valid ? null : pattern.error}
        onChange={(value) => change({ query: value }, "pause")}
        onEnter={() => search(criteria, "once")}
        onEsc={clear}
        onToggleOption={(key: OptionToggle) =>
          change({ options: { ...options, [key]: !options[key] } }, "once")
        }
        onArrowDown={() => {
          if (!shouldHandleArrowDown(session)) return;
          inputRef.current?.blur();
          firstRowFocusRef.current?.();
        }}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
        viewModeDisabled={!hasResults}
      />
      <SearchFilterFields
        value={filters}
        invalid={invalidFilters}
        onChange={(next) => change({ filters: next }, "pause")}
        onEnter={() => search(criteria, "once")}
      />

      {session && (session.status === "running" || session.status === "done") && (
        <SearchStatusHeader
          session={session}
          showLoader={showLoader}
          onCancel={() => cancelSearch(searchId)}
        />
      )}

      <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
        {!hasActiveQuery && <SearchIdleMessage />}

        {session?.status === "error" && (
          <SearchFailedMessage
            message={errorText(session)}
            onRetry={canRetry ? () => search(criteria, "once") : undefined}
          />
        )}

        {hasActiveQuery && session?.status === "done" && !hasResults && <SearchNoResultsMessage />}

        {session && hasResults && (
          <SearchResultsList
            onOpenMatch={onOpenMatch}
            results={session.results}
            onToggleGroup={(relPath) => toggleGroup(searchId, relPath)}
            viewMode={viewMode}
            expandedDirs={expandedDirs}
            onToggleDir={(relPath) => toggleExpandedDir(searchId, relPath)}
            firstRowFocusRef={firstRowFocusRef}
          />
        )}
      </div>
    </div>
  );
}
