import { ChevronRight, CornerLeftUp, Eye, Folder, HardDrive, House } from "lucide-react";
import { type ReactNode, useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Skeleton, SkeletonLine } from "../../ui/skeleton";
import { ErrorNotice } from "./error-notice";
import { type FolderFailure, sameFolder } from "./folder-listing";
import type { FolderBrowser } from "./use-folder-browser";

export function FolderBrowserView({
  browser,
  heading,
  placeholder,
  disabled,
  endedHint,
  listClassName = "flex-1",
}: {
  browser: FolderBrowser;
  heading?: ReactNode;
  placeholder?: string;
  disabled: boolean;
  endedHint?: ReactNode;
  listClassName?: string;
}) {
  const { t } = useTranslation();
  const listboxId = useId();
  const { autocomplete, listing, error, inputRef } = browser;
  const parent = listing?.parent;
  const home = listing?.home;
  const missing = error?.kind === "missing" && listing !== null;
  const drives =
    listing && parent === undefined
      ? (listing.roots ?? []).filter((root) => !sameFolder(root, listing.path))
      : [];

  useEffect(() => {
    inputRef.current?.focus();
  }, [inputRef]);

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          browser.submit();
        }}
        className="flex shrink-0 flex-col gap-1"
      >
        {heading}
        <div className="relative flex items-center gap-2" ref={autocomplete.comboboxRef}>
          {parent !== undefined ? (
            <button
              type="button"
              aria-label={t("sshPicker.go_to_parent")}
              onClick={() => browser.open(parent)}
              disabled={browser.loading || disabled}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-background text-muted-foreground outline-none hover:bg-[var(--state-hover-bg)] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50"
            >
              <CornerLeftUp className="size-4" aria-hidden="true" />
            </button>
          ) : (
            <div className="size-7 shrink-0" aria-hidden="true" />
          )}
          <input
            aria-label={t("sshPicker.remote_path")}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={autocomplete.suggestionsOpen}
            aria-controls={listboxId}
            aria-activedescendant={
              autocomplete.suggestionsOpen && autocomplete.activeSuggestionIndex >= 0
                ? `${listboxId}-${autocomplete.activeSuggestionIndex}`
                : undefined
            }
            ref={browser.inputRef}
            value={browser.input}
            onChange={(e) => browser.type(e.currentTarget.value)}
            onKeyDown={autocomplete.handleKeyDown}
            disabled={disabled}
            autoComplete="off"
            placeholder={placeholder}
            className="min-w-0 flex-1 rounded-(--radius-control) border border-border bg-background px-2 py-1 font-mono text-app-body text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:opacity-50"
          />
          {autocomplete.suggestionsOpen && !disabled ? (
            <div
              id={listboxId}
              role="listbox"
              aria-label={t("sshPicker.path_suggestions")}
              className="absolute left-9 right-0 top-[calc(100%+4px)] z-20 max-h-56 overflow-y-auto floating-panel p-1"
            >
              {autocomplete.suggestionsDirLoading ? (
                <div className="px-2 py-2 text-app-ui-sm text-muted-foreground">
                  {t("sshPicker.loading")}
                </div>
              ) : autocomplete.filteredSuggestions.length === 0 ? (
                <div className="px-2 py-2 text-app-ui-sm text-muted-foreground">
                  {t("sshPicker.no_matching_folders")}
                </div>
              ) : (
                autocomplete.filteredSuggestions.map((entry, index) => (
                  <button
                    key={entry.name}
                    id={`${listboxId}-${index}`}
                    ref={
                      index === autocomplete.activeSuggestionIndex
                        ? autocomplete.activeOptionRef
                        : null
                    }
                    type="button"
                    role="option"
                    aria-selected={index === autocomplete.activeSuggestionIndex}
                    onClick={() => autocomplete.selectSuggestion(entry)}
                    className="flex w-full min-w-0 items-center gap-2 rounded-(--radius-control) px-2 py-1.5 text-left font-mono text-app-ui-sm text-foreground outline-none hover:bg-[var(--state-hover-bg)] aria-selected:bg-[var(--state-active-bg)]"
                  >
                    <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1">
          {home !== undefined && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled || sameFolder(listing?.path ?? "", home)}
              onClick={() => browser.open(home)}
            >
              <House aria-hidden />
              {t("sshPicker.home")}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant={browser.hidden ? "secondary" : "ghost"}
            aria-pressed={browser.hidden}
            disabled={disabled}
            onClick={() => browser.setHidden(!browser.hidden)}
          >
            <Eye aria-hidden />
            {t("sshPicker.show_hidden")}
          </Button>
        </div>
      </form>

      {missing && <FolderError error={error} className="shrink-0 px-2 py-2" />}

      <div
        className={cn(
          "min-h-0 overflow-hidden rounded-(--radius-control) border border-border",
          listClassName,
        )}
      >
        {browser.loading ? (
          <Skeleton
            label={t("sshPicker.loading_listing")}
            className="h-full gap-0 overflow-hidden px-0 py-0"
          >
            {(["psk-0", "psk-1", "psk-2", "psk-3", "psk-4", "psk-5"] as const).map((k) => (
              <SkeletonLine key={k} className="mx-2 my-1 h-8 rounded-(--radius-control)" />
            ))}
          </Skeleton>
        ) : error && !missing ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-4">
            <FolderError error={error} className="w-full px-3 py-2" />
            {error.kind === "ended" && endedHint ? (
              endedHint
            ) : (
              <button
                type="button"
                disabled={disabled}
                onClick={browser.retry}
                className="text-app-ui-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
              >
                {t("action.retry")}
              </button>
            )}
          </div>
        ) : listing && listing.entries.length === 0 && drives.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <EmptyState
              tone="status"
              icon={<Folder className="size-5" aria-hidden="true" />}
              title={t("sshPicker.this_folder_empty")}
              className="py-4"
            />
          </div>
        ) : listing ? (
          <ul
            className="app-scrollbar h-full overflow-y-auto py-1"
            aria-label={t("sshPicker.directory_listing")}
          >
            {drives.map((root) => (
              <FolderRow
                key={root}
                label={root}
                drive
                disabled={disabled}
                onOpen={() => browser.open(root)}
              />
            ))}
            {listing.entries.map(({ name }) => (
              <FolderRow
                key={name}
                label={name}
                disabled={disabled}
                onOpen={() => browser.enter(name)}
                onHoverStart={() => browser.hoverStart(name)}
                onHoverEnd={browser.hoverEnd}
              />
            ))}
            {listing.truncated && (
              <li>
                <p className="px-3 py-1.5 text-app-ui-sm text-muted-foreground">
                  {t("sshPicker.truncated")}
                </p>
              </li>
            )}
          </ul>
        ) : null}
      </div>
    </>
  );
}

function FolderRow({
  label,
  drive = false,
  disabled,
  onOpen,
  onHoverStart,
  onHoverEnd,
}: {
  label: string;
  drive?: boolean;
  disabled: boolean;
  onOpen: () => void;
  onHoverStart?: () => void;
  onHoverEnd?: () => void;
}) {
  const Icon = drive ? HardDrive : Folder;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        onMouseEnter={onHoverStart}
        onMouseLeave={onHoverEnd}
        disabled={disabled}
        className="flex min-h-[44px] w-full items-center gap-2 px-3 py-2 text-left text-app-ui-sm text-foreground outline-none hover:bg-[var(--state-hover-bg)] focus-visible:bg-[var(--state-hover-bg)] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate" title={label}>
          {label}
        </span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </li>
  );
}

export function FolderError({
  error: { message, detail },
  className,
}: {
  error: Pick<FolderFailure, "message" | "detail">;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <ErrorNotice message={message} className={className}>
      {detail && (
        <details className="text-app-micro text-muted-foreground">
          <summary className="cursor-pointer">{t("action.show_details")}</summary>
          <p className="break-all">{detail}</p>
        </details>
      )}
    </ErrorNotice>
  );
}
