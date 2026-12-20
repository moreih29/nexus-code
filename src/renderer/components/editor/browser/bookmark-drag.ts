import { createContext, type RefObject, useEffect, useRef, useState } from "react";
import {
  type BookmarkDrop,
  type BookmarkPlace,
  bookmarkPath,
  dropPlace,
  dropWhere,
} from "@/services/browser/bookmark-drop";
import type { BrowserBookmark } from "../../../../shared/browser/places";

const DRAG_TYPE = "application/x-nexus-bookmark";
const SPRING_OPEN_MS = 500;
const SELECT_AFTER_DRAG_MS = 300;

export interface BookmarkDrag {
  readonly dragged: string | null;
  readonly drop: BookmarkDrop | null;
  readonly openFolders: ReadonlySet<string>;
  start(id: string, event: React.DragEvent): void;
  justEnded(): boolean;
  setFolderOpen(id: string, open: boolean): void;
}

export const DragContext = createContext<BookmarkDrag>({
  dragged: null,
  drop: null,
  openFolders: new Set(),
  start: () => {},
  justEnded: () => false,
  setFolderOpen: () => {},
});

export function menuDropClass(where: BookmarkDrop["where"] | null): string | undefined {
  if (where === "before") return "shadow-[inset_0_2px_0_var(--accent)]";
  if (where === "after") return "shadow-[inset_0_-2px_0_var(--accent)]";
  if (where === "into") return "bg-[var(--state-active-bg)] text-foreground";
  return undefined;
}

interface DragTarget {
  readonly drop: BookmarkDrop | null;
  readonly onBar: boolean;
}

export function useBookmarkDrag({
  bookmarks,
  rowRef,
  openId,
  openFolders,
  setOpenMenu,
  setOpenFolders,
  onMove,
}: {
  bookmarks: readonly BrowserBookmark[];
  rowRef: RefObject<HTMLElement | null>;
  openId: string | null;
  openFolders: ReadonlySet<string>;
  setOpenMenu: (id: string | null) => void;
  setOpenFolders: (folders: ReadonlySet<string>) => void;
  onMove: (id: string, place: BookmarkPlace) => void;
}) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<BookmarkDrop | null>(null);
  const spring = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const endedAt = useRef(0);
  const justEnded = () => Date.now() - endedAt.current < SELECT_AFTER_DRAG_MS;
  const startDrag = (id: string, event: React.DragEvent) => {
    event.dataTransfer.setData(DRAG_TYPE, id);
    event.dataTransfer.effectAllowed = "move";
    setDragged(id);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: the handlers read the tree and the open menus of the render the drag is in, and are set again when either changes.
  useEffect(() => {
    if (dragged === null) return;
    const stopSpring = () => {
      if (spring.current) clearTimeout(spring.current.timer);
      spring.current = null;
    };
    const springOpen = (id: string, open: () => void) => {
      if (spring.current?.id === id) return;
      stopSpring();
      spring.current = { id, timer: setTimeout(open, SPRING_OPEN_MS) };
    };
    const targetOf = (event: DragEvent): DragTarget | null => {
      const element = event.target instanceof Element ? event.target : null;
      const entry = element?.closest<HTMLElement>("[data-bookmark]");
      const path = entry?.dataset.bookmark ? bookmarkPath(bookmarks, entry.dataset.bookmark) : null;
      const target = path?.[path.length - 1];
      if (entry && target) {
        const box = entry.getBoundingClientRect();
        const onBar = entry.dataset.bookmarkAxis !== "y";
        const where = onBar
          ? dropWhere(target.url === undefined, event.clientX - box.left, box.width)
          : dropWhere(target.url === undefined, event.clientY - box.top, box.height);
        return { drop: { id: target.id, where }, onBar };
      }
      const empty = element?.closest<HTMLElement>("[data-bookmark-into]")?.dataset.bookmarkInto;
      if (empty && bookmarkPath(bookmarks, empty)) {
        return { drop: { id: empty, where: "into" }, onBar: false };
      }
      return element && rowRef.current?.contains(element) ? { drop: null, onBar: true } : null;
    };
    const end = () => {
      endedAt.current = Date.now();
      stopSpring();
      setDragged(null);
      setDrop(null);
    };
    const over = (event: DragEvent) => {
      const element = event.target instanceof Element ? event.target : null;
      if (element?.closest("[data-bookmark-more]")) {
        springOpen("more", () => setOpenMenu("more"));
        return;
      }
      const target = targetOf(event);
      if (target === null) {
        stopSpring();
        setDrop(null);
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const next = target.drop;
      setDrop((current) =>
        current?.id === next?.id && current?.where === next?.where ? current : next,
      );
      if (next?.where !== "into" || next.id === dragged) {
        stopSpring();
        return;
      }
      if (target.onBar) {
        if (openId !== next.id) springOpen(next.id, () => setOpenMenu(next.id));
        return;
      }
      if (openFolders.has(next.id) || openId === next.id) return;
      springOpen(next.id, () => {
        const folders = (bookmarkPath(bookmarks, next.id) ?? []).map((node) => node.id);
        setOpenFolders(new Set(folders.filter((id) => id !== openId)));
      });
    };
    const dropped = (event: DragEvent) => {
      const target = targetOf(event);
      if (target !== null) {
        event.preventDefault();
        const place = dropPlace(bookmarks, dragged, target.drop);
        if (place) onMove(dragged, place);
        if (target.onBar && target.drop?.where !== "into") setOpenMenu(null);
      }
      end();
    };
    document.addEventListener("dragover", over);
    document.addEventListener("drop", dropped);
    document.addEventListener("dragend", end);
    document.addEventListener("pointermove", end);
    return () => {
      stopSpring();
      document.removeEventListener("dragover", over);
      document.removeEventListener("drop", dropped);
      document.removeEventListener("dragend", end);
      document.removeEventListener("pointermove", end);
    };
  }, [dragged, bookmarks, openId, openFolders]);

  return { dragged, drop, startDrag, justEnded };
}
