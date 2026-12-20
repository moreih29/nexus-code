import { ChevronsRight, Folder, Globe } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenuAtPoint,
  DropdownMenuContent,
  DropdownMenuItem,
  type DropdownMenuPoint,
  DropdownMenuRoot,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuText,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { ipcCallResult } from "@/ipc/client";
import { useBrowserBookmarks } from "@/state/stores/browser-bookmarks";
import { cn } from "@/utils/cn";
import type { BrowserBookmark } from "../../../../shared/browser/places";

const ITEM_CLASS = cn(
  "flex h-6 max-w-[180px] shrink-0 items-center gap-1.5 rounded-(--radius-control) px-1.5",
  "text-app-ui-sm text-muted-foreground transition-colors",
  "hover:bg-[var(--state-hover-bg)] hover:text-foreground",
  "data-[state=open]:bg-[var(--state-active-bg)] data-[state=open]:text-foreground",
);

function label(bookmark: BrowserBookmark): string {
  return bookmark.title || bookmark.url || "";
}

function BookmarkIcon({ bookmark }: { bookmark: BrowserBookmark }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (bookmark.url === undefined) return <Folder aria-hidden className="size-3.5 shrink-0" />;
  if (!bookmark.icon || failed === bookmark.icon) {
    return <Globe aria-hidden className="size-3.5 shrink-0" />;
  }
  return (
    <img
      aria-hidden
      alt=""
      src={bookmark.icon}
      draggable={false}
      onError={() => setFailed(bookmark.icon ?? null)}
      className="size-3.5 shrink-0 object-contain"
    />
  );
}

function MenuEntries({
  bookmarks,
  onNavigate,
}: {
  bookmarks: readonly BrowserBookmark[];
  onNavigate: (url: string) => void;
}) {
  const { t } = useTranslation();
  if (bookmarks.length === 0) {
    return <DropdownMenuText muted>{t("browser.bookmark_folder_empty")}</DropdownMenuText>;
  }
  return bookmarks.map((bookmark) => {
    const row = (
      <span className="flex min-w-0 max-w-[320px] items-center gap-2">
        <BookmarkIcon bookmark={bookmark} />
        <span className="truncate">{label(bookmark)}</span>
      </span>
    );
    const url = bookmark.url;
    if (url !== undefined) {
      return (
        <DropdownMenuItem key={bookmark.id} onSelect={() => onNavigate(url)}>
          {row}
        </DropdownMenuItem>
      );
    }
    return (
      <DropdownMenuSub key={bookmark.id}>
        <DropdownMenuSubTrigger>{row}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <MenuEntries bookmarks={bookmark.children ?? []} onNavigate={onNavigate} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  });
}

function BarEntry({
  bookmark,
  hidden,
  open,
  onOpenChange,
  onNavigate,
  onMenu,
}: {
  bookmark: BrowserBookmark;
  hidden: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: (url: string) => void;
  onMenu: (point: DropdownMenuPoint) => void;
}) {
  const shared = {
    type: "button" as const,
    className: ITEM_CLASS,
    tabIndex: hidden ? -1 : 0,
    "aria-hidden": hidden || undefined,
    "data-bookmark": bookmark.id,
    onContextMenu: (event: React.MouseEvent) => {
      event.preventDefault();
      onMenu({ x: event.clientX, y: event.clientY });
    },
  };
  const content = (
    <>
      <BookmarkIcon bookmark={bookmark} />
      <span className="truncate">{label(bookmark)}</span>
    </>
  );
  const url = bookmark.url;
  if (url !== undefined) {
    return (
      <button {...shared} onClick={() => onNavigate(url)}>
        {content}
      </button>
    );
  }
  return (
    <DropdownMenuRoot open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger>
        <button {...shared}>{content}</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <MenuEntries bookmarks={bookmark.children ?? []} onNavigate={onNavigate} />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

export function BookmarkBar({ onNavigate }: { onNavigate: (url: string) => void }) {
  const { t } = useTranslation();
  const bookmarks = useBrowserBookmarks();
  const rowRef = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(Number.POSITIVE_INFINITY);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const setOpen = (id: string, open: boolean) =>
    setOpenMenu((current) => (open ? id : current === id ? null : current));
  const [menu, setMenu] = useState<{ id: string; point: DropdownMenuPoint } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the bookmarks decide which entries the row holds, so a change re-measures how many of them fit.
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (row === null) return;
    const measure = () => {
      const entries = [...row.querySelectorAll<HTMLElement>("[data-bookmark]")];
      const top = entries[0]?.offsetTop ?? 0;
      const firstBelow = entries.findIndex((entry) => entry.offsetTop > top);
      setFits(firstBelow === -1 ? Number.POSITIVE_INFINITY : firstBelow);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [bookmarks]);

  if (bookmarks.length === 0) return null;
  const rest = bookmarks.slice(fits);

  return (
    <nav
      aria-label={t("browser.bookmarks_bar")}
      data-testid="browser-bookmark-bar"
      className="flex items-center gap-1 border-b border-[var(--surface-island-border)] px-2 py-0.5"
    >
      <div ref={rowRef} className="flex h-6 min-w-0 flex-1 flex-wrap gap-x-0.5 overflow-hidden">
        {bookmarks.map((bookmark, index) => (
          <BarEntry
            key={bookmark.id}
            bookmark={bookmark}
            hidden={index >= fits}
            open={openMenu === bookmark.id}
            onOpenChange={(open) => setOpen(bookmark.id, open)}
            onNavigate={onNavigate}
            onMenu={(point) => setMenu({ id: bookmark.id, point })}
          />
        ))}
      </div>
      {rest.length > 0 && (
        <DropdownMenuRoot open={openMenu === "more"} onOpenChange={(open) => setOpen("more", open)}>
          <DropdownMenuTrigger>
            <IconButton label={t("browser.bookmarks_more")} size="sm" className="[&_svg]:size-3.5">
              <ChevronsRight aria-hidden />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <MenuEntries bookmarks={rest} onNavigate={onNavigate} />
          </DropdownMenuContent>
        </DropdownMenuRoot>
      )}
      <DropdownMenuAtPoint point={menu?.point ?? null} onClose={() => setMenu(null)}>
        <DropdownMenuItem
          onSelect={() => {
            if (menu) void ipcCallResult("browserPlaces", "removeBookmark", { id: menu.id });
          }}
        >
          {t("browser.bookmark_delete")}
        </DropdownMenuItem>
      </DropdownMenuAtPoint>
    </nav>
  );
}
