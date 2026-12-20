import { ChevronsRight, Folder, Globe } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenuAtPoint,
  DropdownMenuContent,
  DropdownMenuItem,
  type DropdownMenuPoint,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuText,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import { ipcCallResult } from "@/ipc/client";
import { type BookmarkDrop, dropPlace, dropWhere } from "@/services/browser/bookmark-drop";
import { useBookmarkBarStore } from "@/state/stores/browser-bookmark-bar";
import { useBrowserBookmarks } from "@/state/stores/browser-bookmarks";
import { cn } from "@/utils/cn";
import type { BrowserBookmark } from "../../../../shared/browser/places";

const ITEM_CLASS = cn(
  "flex h-6 max-w-[180px] shrink-0 items-center gap-1.5 rounded-(--radius-control) px-1.5",
  "text-app-ui-sm text-muted-foreground transition-colors",
  "hover:bg-[var(--state-hover-bg)] hover:text-foreground",
  "data-[state=open]:bg-[var(--state-active-bg)] data-[state=open]:text-foreground",
);

const DRAG_TYPE = "application/x-nexus-bookmark";

interface MenuTarget {
  point: DropdownMenuPoint;
  bookmark: BrowserBookmark | null;
  nested: boolean;
}

type OpenMenu = (bookmark: BrowserBookmark, event: React.MouseEvent, nested: boolean) => void;

type Naming =
  | { kind: "rename"; bookmark: BrowserBookmark }
  | { kind: "folder"; parentId: string | null };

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
  onMenu,
}: {
  bookmarks: readonly BrowserBookmark[];
  onNavigate: (url: string) => void;
  onMenu: OpenMenu;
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
        <DropdownMenuItem
          key={bookmark.id}
          onSelect={() => onNavigate(url)}
          onContextMenu={(event) => onMenu(bookmark, event, true)}
        >
          {row}
        </DropdownMenuItem>
      );
    }
    return (
      <DropdownMenuSub key={bookmark.id}>
        <DropdownMenuSubTrigger onContextMenu={(event) => onMenu(bookmark, event, true)}>
          {row}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <MenuEntries
            bookmarks={bookmark.children ?? []}
            onNavigate={onNavigate}
            onMenu={onMenu}
          />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  });
}

function BarEntry({
  bookmark,
  hidden,
  open,
  drop,
  onOpenChange,
  onNavigate,
  onMenu,
  onDragStart,
  onDragEnd,
}: {
  bookmark: BrowserBookmark;
  hidden: boolean;
  open: boolean;
  drop: BookmarkDrop["where"] | null;
  onOpenChange: (open: boolean) => void;
  onNavigate: (url: string) => void;
  onMenu: OpenMenu;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const shared = {
    type: "button" as const,
    className: cn(
      ITEM_CLASS,
      drop === "before" && "shadow-[inset_2px_0_0_var(--accent)]",
      drop === "after" && "shadow-[inset_-2px_0_0_var(--accent)]",
      drop === "into" && "bg-[var(--state-active-bg)] text-foreground",
    ),
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      event.dataTransfer.setData(DRAG_TYPE, bookmark.id);
      event.dataTransfer.effectAllowed = "move";
      onDragStart();
    },
    onDragEnd,
    tabIndex: hidden ? -1 : 0,
    "aria-hidden": hidden || undefined,
    "data-bookmark": bookmark.id,
    onContextMenu: (event: React.MouseEvent) => onMenu(bookmark, event, false),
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
        <MenuEntries bookmarks={bookmark.children ?? []} onNavigate={onNavigate} onMenu={onMenu} />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

export function BookmarkBar({
  profile,
  onNavigate,
}: {
  profile: string | null;
  onNavigate: (url: string) => void;
}) {
  const { t } = useTranslation();
  const bookmarks = useBrowserBookmarks(profile);
  const scope = profile ? { profile } : {};
  const rowRef = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(Number.POSITIVE_INFINITY);
  const [openId, setOpenMenu] = useState<string | null>(null);
  const setOpen = (id: string, open: boolean) =>
    setOpenMenu((current) => (open ? id : current === id ? null : current));
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<BookmarkDrop | null>(null);
  const hidden = useBookmarkBarStore((state) => state.hidden);
  const setHidden = useBookmarkBarStore((state) => state.setHidden);
  const openMenu: OpenMenu = (bookmark, event, nested) => {
    event.preventDefault();
    event.stopPropagation();
    setOpenMenu(null);
    setMenu({ point: { x: event.clientX, y: event.clientY }, bookmark, nested });
  };
  const dropAt = (event: React.DragEvent): BookmarkDrop | null => {
    const entry = (event.target as HTMLElement).closest<HTMLElement>("[data-bookmark]");
    const id = entry?.dataset.bookmark;
    const target = bookmarks.find((bookmark) => bookmark.id === id);
    if (!entry || !target) return null;
    const box = entry.getBoundingClientRect();
    return {
      id: target.id,
      where: dropWhere(target.url === undefined, event.clientX - box.left, box.width),
    };
  };
  const endDrag = () => {
    setDragged(null);
    setDrop(null);
  };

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

  if (bookmarks.length === 0 || hidden) return null;
  const rest = bookmarks.slice(fits);
  const target = menu?.bookmark ?? null;

  return (
    <nav
      aria-label={t("browser.bookmarks_bar")}
      data-testid="browser-bookmark-bar"
      className="flex items-center gap-1 border-b border-[var(--surface-island-border)] px-2 py-0.5"
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu({ point: { x: event.clientX, y: event.clientY }, bookmark: null, nested: false });
      }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the row only receives bookmarks dragged along it; every action is also in the right-click menu. */}
      <div
        ref={rowRef}
        className="flex h-6 min-w-0 flex-1 flex-wrap gap-x-0.5 overflow-hidden"
        onDragOver={(event) => {
          if (dragged === null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const next = dropAt(event);
          setDrop((current) =>
            current?.id === next?.id && current?.where === next?.where ? current : next,
          );
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(null);
        }}
        onDrop={(event) => {
          if (dragged === null) return;
          event.preventDefault();
          const place = dropPlace(bookmarks, dragged, dropAt(event));
          if (place)
            void ipcCallResult("browserPlaces", "moveBookmark", {
              id: dragged,
              ...place,
              ...scope,
            });
          endDrag();
        }}
      >
        {bookmarks.map((bookmark, index) => (
          <BarEntry
            key={bookmark.id}
            bookmark={bookmark}
            hidden={index >= fits}
            open={openId === bookmark.id}
            drop={drop?.id === bookmark.id && dragged !== bookmark.id ? drop.where : null}
            onOpenChange={(open) => setOpen(bookmark.id, open)}
            onNavigate={onNavigate}
            onMenu={openMenu}
            onDragStart={() => setDragged(bookmark.id)}
            onDragEnd={endDrag}
          />
        ))}
      </div>
      {rest.length > 0 && (
        <DropdownMenuRoot open={openId === "more"} onOpenChange={(open) => setOpen("more", open)}>
          <DropdownMenuTrigger>
            <IconButton label={t("browser.bookmarks_more")} size="sm" className="[&_svg]:size-3.5">
              <ChevronsRight aria-hidden />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <MenuEntries bookmarks={rest} onNavigate={onNavigate} onMenu={openMenu} />
          </DropdownMenuContent>
        </DropdownMenuRoot>
      )}
      <DropdownMenuAtPoint point={menu?.point ?? null} onClose={() => setMenu(null)}>
        {target && (
          <DropdownMenuItem onSelect={() => setNaming({ kind: "rename", bookmark: target })}>
            {t("browser.bookmark_rename")}
          </DropdownMenuItem>
        )}
        {target && menu?.nested && (
          <DropdownMenuItem
            onSelect={() => {
              void ipcCallResult("browserPlaces", "moveBookmark", {
                id: target.id,
                parentId: null,
                beforeId: null,
                ...scope,
              });
            }}
          >
            {t("browser.bookmark_to_bar")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() =>
            setNaming({
              kind: "folder",
              parentId: target && target.url === undefined ? target.id : null,
            })
          }
        >
          {t("browser.bookmark_new_folder")}
        </DropdownMenuItem>
        {target && (
          <DropdownMenuItem
            onSelect={() => {
              void ipcCallResult("browserPlaces", "removeBookmark", { id: target.id, ...scope });
            }}
          >
            {t("browser.bookmark_delete")}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setHidden(true)}>
          {t("browser.bookmark_bar_hide")}
        </DropdownMenuItem>
      </DropdownMenuAtPoint>
      <PromptDialog
        request={
          naming === null
            ? null
            : {
                title: t(
                  naming.kind === "rename"
                    ? "browser.bookmark_rename"
                    : "browser.bookmark_new_folder",
                ),
                label: t("browser.bookmark_name"),
                defaultValue: naming.kind === "rename" ? naming.bookmark.title : "",
              }
        }
        onCancel={() => setNaming(null)}
        onConfirm={(title) => {
          const request = naming;
          setNaming(null);
          if (request?.kind === "rename") {
            void ipcCallResult("browserPlaces", "renameBookmark", {
              id: request.bookmark.id,
              title,
              ...scope,
            });
          } else if (request) {
            void ipcCallResult("browserPlaces", "addBookmarkFolder", {
              title,
              parentId: request.parentId,
              ...scope,
            });
          }
        }}
      />
    </nav>
  );
}
