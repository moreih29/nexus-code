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

export function dropWhere(isFolder: boolean, offset: number, size: number): DropWhere {
  const at = size > 0 ? offset / size : 0;
  if (!isFolder) return at < 0.5 ? "before" : "after";
  if (at < FOLDER_EDGE) return "before";
  return at > 1 - FOLDER_EDGE ? "after" : "into";
}

export function bookmarkPath(
  tree: readonly BrowserBookmark[],
  id: string,
): BrowserBookmark[] | null {
  for (const node of tree) {
    if (node.id === id) return [node];
    const inside = node.children ? bookmarkPath(node.children, id) : null;
    if (inside) return [node, ...inside];
  }
  return null;
}

export function dropPlace(
  tree: readonly BrowserBookmark[],
  dragged: string,
  drop: BookmarkDrop | null,
): BookmarkPlace | null {
  if (drop === null) return { parentId: null, beforeId: null };
  const path = bookmarkPath(tree, drop.id);
  if (!path || path.some((node) => node.id === dragged)) return null;
  if (drop.where === "into") return { parentId: drop.id, beforeId: null };
  const parent = path[path.length - 2] ?? null;
  const siblings = parent ? (parent.children ?? []) : tree;
  const at = siblings.findIndex((bookmark) => bookmark.id === drop.id);
  const before = drop.where === "before" ? siblings[at] : siblings[at + 1];
  if (before?.id === dragged) return null;
  const from = siblings.findIndex((bookmark) => bookmark.id === dragged);
  if (from !== -1 && siblings[from + 1]?.id === before?.id) return null;
  return { parentId: parent?.id ?? null, beforeId: before?.id ?? null };
}
