import { Search, X } from "lucide-react";
import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { PickedSpeaker } from "./transcript-recording";

export function TranscriptToolbar({
  alone,
  clearSpeaker,
  hasRecordings,
  searchToggleRef,
  searching,
  closeSearch,
  setSearching,
  onClose,
  searchRef,
  query,
  setQuery,
  matches,
}: {
  alone: { name: string; color: string | null } | null;
  clearSpeaker: (focus?: boolean) => void;
  hasRecordings: boolean;
  searchToggleRef: RefObject<HTMLButtonElement | null>;
  searching: boolean;
  closeSearch: () => void;
  setSearching: (value: boolean) => void;
  onClose: () => void;
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  setQuery: (value: string) => void;
  matches: number;
}) {
  const { t } = useTranslation("notes");
  return (
    <>
      {" "}
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-3">
        <span className="shrink-0 whitespace-nowrap text-app-ui-sm font-medium text-foreground">
          {t("transcript.title")}
        </span>
        <div className="mr-auto flex min-w-0 pl-1">
          {alone && (
            <PickedSpeaker
              name={alone.name}
              color={alone.color}
              onClear={() => {
                clearSpeaker();
              }}
            />
          )}
        </div>
        {hasRecordings && (
          <button
            ref={searchToggleRef}
            type="button"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-(--radius-control) text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground aria-pressed:bg-[var(--state-active-bg)] aria-pressed:text-foreground"
            onClick={() => (searching ? closeSearch() : setSearching(true))}
            aria-label={t("transcript.search")}
            aria-pressed={searching}
            title={t("transcript.search")}
            data-testid="transcript-search-toggle"
          >
            <Search className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-(--radius-control) text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground"
          onClick={onClose}
          aria-label={t("transcript.hide")}
          title={t("transcript.hide")}
        >
          <X className="size-3.5" />
        </button>
      </div>
      {searching && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              if (query) setQuery("");
              else if (alone) clearSpeaker(false);
              else closeSearch();
            }}
            placeholder={t("transcript.searchPlaceholder")}
            aria-label={t("transcript.search")}
            className="h-7 min-w-0 flex-1 rounded-(--radius-control) border border-border bg-transparent px-2 text-app-ui-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
            data-testid="transcript-search"
          />
          {query.trim() && (
            <span
              className="shrink-0 text-app-micro text-muted-foreground tabular-nums"
              aria-live="polite"
              data-testid="transcript-search-count"
            >
              {matches}
            </span>
          )}
        </div>
      )}
    </>
  );
}
