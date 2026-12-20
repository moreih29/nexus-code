import { Clock, EyeOff, Star, UserRound } from "lucide-react";
import { Popover as RadixPopover } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { POPOVER_CLASS } from "@/components/ui/popover";
import { tooltipProps } from "@/components/ui/tooltip";
import { ipcCallResult } from "@/ipc/client";
import { useBrowserBookmarks } from "@/state/stores/browser-bookmarks";
import { cn } from "@/utils/cn";
import { isImeComposing } from "@/utils/ime";
import {
  BROWSER_BOOKMARK_TITLE_MAX,
  BROWSER_BOOKMARK_URL_MAX,
  BROWSER_PLACE_QUERY_MAX,
  type BrowserPlace,
  bookmarkedUrls,
} from "../../../../shared/browser/places";
import { classifyUrl } from "../../../../shared/browser/url-classifier";

const SUGGEST_AFTER_MS = 80;

interface UrlBarProps {
  currentUrl: string;
  title?: string;
  faviconUrl?: string | null;
  isLoading: boolean;
  onNavigate: (url: string) => void;
  autoFocus?: boolean;
  focusToken?: number;
  zoomPercent?: number;
  onZoomReset?: () => void;
  isPrivate?: boolean;
  profileName?: string | null;
  profile?: string | null;
  className?: string;
}

export function UrlBar({
  currentUrl,
  title = "",
  faviconUrl = null,
  isLoading,
  onNavigate,
  autoFocus = false,
  focusToken = 0,
  zoomPercent = 100,
  onZoomReset,
  isPrivate = false,
  profileName = null,
  profile = null,
  className,
}: UrlBarProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [localValue, setLocalValue] = useState(currentUrl);
  const [isFocused, setIsFocused] = useState(false);
  const [blockedError, setBlockedError] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<BrowserPlace[]>([]);
  const [chosen, setChosen] = useState(-1);
  const bookmarks = useBrowserBookmarks(profile);
  const bookmarked = useMemo(
    () => bookmarkedUrls(bookmarks).has(currentUrl),
    [bookmarks, currentUrl],
  );
  const canBookmark =
    /^https?:\/\//i.test(currentUrl) && currentUrl.length <= BROWSER_BOOKMARK_URL_MAX;

  useEffect(() => {
    const query = typed?.trim() ?? "";
    if (!query || query.length > BROWSER_PLACE_QUERY_MAX) {
      setSuggestions([]);
      setChosen(-1);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void ipcCallResult("browserPlaces", "search", {
        query,
        ...(profile ? { profile } : {}),
      }).then((result) => {
        if (!live) return;
        setSuggestions(result.ok ? result.value : []);
        setChosen(-1);
      });
    }, SUGGEST_AFTER_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [typed, profile]);

  function go(url: string) {
    setTyped(null);
    setBlockedError(null);
    onNavigate(url);
    inputRef.current?.blur();
  }

  useEffect(() => {
    if (!isFocused) {
      setLocalValue(currentUrl);
    }
  }, [currentUrl, isFocused]);

  useEffect(() => {
    if (focusToken === 0) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusToken]);

  function handleFocus() {
    setIsFocused(true);
    setBlockedError(null);
    inputRef.current?.select();
  }

  function handleBlur() {
    setIsFocused(false);
    setLocalValue(currentUrl);
    setBlockedError(null);
    setTyped(null);
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    setLocalValue(e.target.value);
    setTyped(e.target.value);
    setBlockedError(null);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (isImeComposing(e)) return;
    if (suggestions.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      const next = chosen + step;
      setChosen(next < -1 ? suggestions.length - 1 : next >= suggestions.length ? -1 : next);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const picked = suggestions[chosen];
      if (picked) {
        go(picked.url);
        return;
      }
      const result = classifyUrl(localValue);
      if (result.kind === "blocked") {
        setBlockedError(result.error ?? t("browser.url_blocked_default"));
        return;
      }
      go(result.url);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (suggestions.length > 0) {
        setTyped(null);
        return;
      }
      setLocalValue(currentUrl);
      setBlockedError(null);
      inputRef.current?.blur();
    }
  }

  return (
    <div className={cn("flex flex-col flex-1 min-w-0", className)}>
      <RadixPopover.Root open={isFocused && suggestions.length > 0}>
        <RadixPopover.Anchor asChild>
          <div
            className={cn(
              "flex items-center flex-1 rounded-(--radius-control)",
              "bg-[var(--surface-island-bg,hsl(var(--background)))]",
              "border border-[var(--surface-island-border)]",
              "px-2 h-7",
              "transition-colors",
              isFocused && "ring-[3px] ring-ring/50 border-ring",
              isLoading &&
                !isFocused &&
                "border-[var(--state-loading-indicator,var(--surface-island-border))]",
              blockedError && "border-destructive ring-destructive/20 ring-[3px]",
            )}
          >
            {isPrivate && (
              <span
                data-testid="browser-private-badge"
                {...tooltipProps(t("browser.private_hint"))}
                className="mr-2 flex shrink-0 items-center gap-1 text-app-label text-muted-foreground"
              >
                <EyeOff aria-hidden className="size-3.5" />
                {t("browser.private")}
              </span>
            )}
            {profileName && (
              <span
                data-testid="browser-profile-badge"
                {...tooltipProps(t("browser.profile_hint", { name: profileName }))}
                className="mr-2 flex max-w-32 shrink-0 items-center gap-1 text-app-label text-muted-foreground"
              >
                <UserRound aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{profileName}</span>
              </span>
            )}
            <input
              ref={inputRef}
              type="text"
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              aria-label={t("browser.url_aria")}
              placeholder={t("browser.url_placeholder")}
              value={localValue}
              // biome-ignore lint/a11y/noAutofocus: new browser tabs auto-focus the URL bar so the user can type immediately
              autoFocus={autoFocus}
              onFocus={handleFocus}
              onBlur={handleBlur}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              className={cn(
                "flex-1 min-w-0 bg-transparent outline-none",
                "text-app-ui-sm text-foreground placeholder:text-muted-foreground",
                "selection:bg-[var(--selection-bg,rgba(99,179,237,0.3))]",
              )}
            />
            {zoomPercent !== 100 && (
              <button
                type="button"
                aria-label={t("browser.zoom_reset", { percent: zoomPercent })}
                {...tooltipProps(t("browser.zoom_reset", { percent: zoomPercent }))}
                data-testid="browser-zoom-badge"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onZoomReset}
                className={cn(
                  "ml-1 flex h-5 shrink-0 items-center rounded-(--radius-control) px-1",
                  "text-app-label tabular-nums text-muted-foreground transition-colors",
                  "hover:bg-[var(--state-hover-bg)] hover:text-foreground",
                )}
              >
                {zoomPercent}%
              </button>
            )}
            {canBookmark && (
              <button
                type="button"
                aria-pressed={bookmarked}
                aria-label={t(bookmarked ? "browser.bookmark_remove" : "browser.bookmark_add")}
                {...tooltipProps(
                  t(bookmarked ? "browser.bookmark_remove" : "browser.bookmark_add"),
                )}
                data-testid="browser-bookmark-toggle"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  void ipcCallResult("browserPlaces", "setBookmarked", {
                    url: currentUrl,
                    title: title.slice(0, BROWSER_BOOKMARK_TITLE_MAX),
                    on: !bookmarked,
                    ...(faviconUrl && faviconUrl.length <= BROWSER_BOOKMARK_URL_MAX
                      ? { icon: faviconUrl }
                      : {}),
                    ...(profile ? { profile } : {}),
                  });
                }}
                className={cn(
                  "-mr-1 ml-1 flex size-5 shrink-0 items-center justify-center",
                  "rounded-(--radius-control) text-muted-foreground transition-colors",
                  "hover:bg-[var(--state-hover-bg)] hover:text-foreground",
                  bookmarked && "text-foreground",
                )}
              >
                <Star aria-hidden className={cn("size-3.5", bookmarked && "fill-current")} />
              </button>
            )}
          </div>
        </RadixPopover.Anchor>
        <RadixPopover.Portal>
          <RadixPopover.Content
            side="bottom"
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className={cn(POPOVER_CLASS, "w-(--radix-popover-trigger-width)")}
          >
            <div role="listbox" aria-label={t("browser.suggestions_aria")}>
              {suggestions.map((place, index) => (
                <div
                  key={place.url}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === chosen}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    go(place.url);
                  }}
                  onMouseEnter={() => setChosen(index)}
                  className={cn(
                    "flex cursor-default items-center gap-2 rounded-(--radius-control) px-2 py-1",
                    index === chosen && "bg-[var(--state-hover-bg)]",
                  )}
                >
                  {place.kind === "bookmark" ? (
                    <Star
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-label={t("browser.suggestion_bookmark")}
                    />
                  ) : (
                    <Clock
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-label={t("browser.suggestion_visit")}
                    />
                  )}
                  <span className="min-w-0 shrink truncate text-foreground">
                    {place.title || place.url}
                  </span>
                  {place.title && (
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      {place.url}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </RadixPopover.Content>
        </RadixPopover.Portal>
      </RadixPopover.Root>
      {blockedError && (
        <p className="mt-0.5 text-app-label text-destructive px-1" role="alert">
          {blockedError}
        </p>
      )}
    </div>
  );
}
