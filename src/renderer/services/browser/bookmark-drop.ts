import type { BrowserBookmark } from "../../../shared/browser/places";

export type DropWhere = "before" | "after" | "into";

export interface BookmarkDrop {
  readonly id: string;
  readonly where: DropWhere;
}

export interface BookmarkPlace {
  readonly parentId: string | null;
  readonly beforeId: string | null;
}

const FOLDER_EDGE = 0.25;

export function dropWhere(isFolder: boolean, offset: number, width: number): DropWhere {
  const at = width > 0 ? offset / width : 0;
  if (!isFolder) return at < 0.5 ? "before" : "after";
  if (at < FOLDER_EDGE) return "before";
  return at > 1 - FOLDER_EDGE ? "after" : "into";
}

export function dropPlace(
  bar: readonly BrowserBookmark[],
  dragged: string,
  drop: BookmarkDrop | null,
): BookmarkPlace | null {
  if (drop === null) return { parentId: null, beforeId: null };
  if (drop.id === dragged) return null;
  if (drop.where === "into") return { parentId: drop.id, beforeId: null };
  const at = bar.findIndex((bookmark) => bookmark.id === drop.id);
  if (at === -1) return null;
  const before = drop.where === "before" ? bar[at] : bar[at + 1];
  const from = bar.findIndex((bookmark) => bookmark.id === dragged);
  if (before?.id === dragged) return null;
  if (from !== -1 && bar[from + 1]?.id === before?.id) return null;
  return { parentId: null, beforeId: before?.id ?? null };
}
