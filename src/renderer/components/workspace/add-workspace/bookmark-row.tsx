import { Folder, LoaderCircle, Server, Star, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ConnectionProfile, FolderBookmark } from "../../../../shared/types/entry-points";
import { ErrorNotice } from "./error-notice";
import { folderName, formatSshSecondaryLine, formatSshTooltip } from "./ssh-helpers";

interface ErrorBannerProps {
  readonly message: string;
  readonly profileId: string | null;
  readonly onSettings: ((profileId: string) => void) | null;
}

export function ErrorBanner({
  message,
  profileId,
  onSettings,
}: ErrorBannerProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <ErrorNotice message={message} className="px-3 py-2" iconSize="md">
      {profileId && onSettings ? (
        <button
          type="button"
          onClick={() => onSettings(profileId)}
          className="self-start rounded-(--radius-control) text-app-ui-sm text-[var(--state-error-fg)] underline underline-offset-2 outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        >
          {t("action.open_connection_settings")}
        </button>
      ) : null}
    </ErrorNotice>
  );
}

interface BookmarkRowProps {
  readonly bookmark: FolderBookmark;
  readonly profile: ConnectionProfile | null;
  readonly disabled: boolean;
  readonly reconnecting: boolean;
  readonly error: string | null;
  readonly errorProfileId: string | null;
  readonly onOpen: () => void;
  readonly onToggleFavorite: (event: React.MouseEvent) => void;
  readonly onRemove: (event: React.MouseEvent) => void;
  readonly onOpenSettings: (profileId: string) => void;
}

export function BookmarkRow({
  bookmark,
  profile,
  disabled,
  reconnecting,
  error,
  errorProfileId,
  onOpen,
  onToggleFavorite,
  onRemove,
  onOpenSettings,
}: BookmarkRowProps): React.JSX.Element {
  const { t } = useTranslation();
  const isFavorite = bookmark.favorite;
  const isLocal = bookmark.kind === "local";

  const displayName = isLocal
    ? (bookmark.label ?? folderName(bookmark.absPath))
    : folderName(bookmark.absPath);

  let pathDisplay = bookmark.absPath;
  let titleTooltip = bookmark.absPath;
  if (!isLocal && profile) {
    pathDisplay = formatSshSecondaryLine({ user: profile.user, host: profile.host });
    titleTooltip = formatSshTooltip({
      user: profile.user,
      host: profile.host,
      port: profile.port,
      remotePath: bookmark.absPath,
    });
  }

  return (
    <li>
      <div
        className={`group flex items-center rounded-(--radius-control) hover:bg-[var(--state-hover-bg)]${
          disabled ? " pointer-events-none opacity-50" : ""
        }`}
      >
        <button
          type="button"
          disabled={disabled}
          onClick={onOpen}
          title={titleTooltip}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-(--radius-control) px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        >
          {reconnecting ? (
            <LoaderCircle
              className="size-4 shrink-0 animate-spin text-muted-foreground"
              aria-hidden="true"
            />
          ) : isLocal ? (
            <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <Server className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}

          <span className="min-w-0 flex-1">
            <span className="block truncate text-app-ui-sm text-foreground">{displayName}</span>
            <span className="block min-w-0 truncate text-app-micro text-[var(--editor-text-muted)]">
              {pathDisplay}
            </span>
          </span>
        </button>

        <span className="flex shrink-0 items-center pr-2">
          <span
            className="flex size-8 shrink-0 items-center justify-center text-muted-foreground transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
            aria-hidden="true"
          >
            {isFavorite ? <Star className="size-4" fill="currentColor" /> : null}
          </span>

          <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <button
              type="button"
              aria-label={
                isFavorite ? t("workspace.remove_from_favorites") : t("workspace.add_to_favorites")
              }
              onClick={onToggleFavorite}
              className="inline-flex size-8 items-center justify-center rounded-(--radius-control) text-muted-foreground outline-none pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto hover:bg-[var(--state-hover-bg)] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            >
              <Star
                className="size-4"
                fill={isFavorite ? "currentColor" : "none"}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              aria-label={t("workspace.remove_from_list")}
              onClick={onRemove}
              className="inline-flex size-8 items-center justify-center rounded-(--radius-control) text-muted-foreground outline-none pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto hover:bg-[var(--state-hover-bg)] hover:text-[var(--state-error-fg)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </button>
          </span>
        </span>
      </div>

      {error ? (
        <div className="px-2 pb-1">
          <ErrorBanner
            message={error}
            profileId={errorProfileId}
            onSettings={errorProfileId ? onOpenSettings : null}
          />
        </div>
      ) : null}
    </li>
  );
}
