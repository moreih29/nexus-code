import { beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserPlaces } from "../../../../../src/main/features/browser/places";
import {
  bookmarkPath,
  dropPlace,
  dropWhere,
} from "../../../../../src/renderer/services/browser/bookmark-drop";
import type { BrowserBookmark } from "../../../../../src/shared/browser/places";

let file: string;
let places: BrowserPlaces;

function titles(nodes: readonly BrowserBookmark[]): unknown[] {
  return nodes.map((node) => (node.children ? [node.title, titles(node.children)] : node.title));
}

function idOf(title: string, nodes: readonly BrowserBookmark[] = places.bookmarks()): string {
  for (const node of nodes) {
    if (node.title === title) return node.id;
    const inside = node.children ? idOf(title, node.children) : "";
    if (inside) return inside;
  }
  return "";
}

beforeEach(() => {
  file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bookmark-editing-")), "places.json");
  places = new BrowserPlaces(file);
  places.importBookmarks([
    { title: "A", url: "https://example.com/a" },
    {
      title: "Folder",
      children: [
        { title: "B", url: "https://example.com/b" },
        { title: "Inner", children: [{ title: "C", url: "https://example.com/c" }] },
      ],
    },
    { title: "D", url: "https://example.com/d" },
  ]);
});

describe("bookmark editing", () => {
  test("renames a bookmark and a folder, and the address bar suggests the new name", () => {
    expect(places.renameBookmark(idOf("B"), "  Bee  ")).toBe(true);
    expect(places.renameBookmark(idOf("Folder"), "Things")).toBe(true);
    expect(places.renameBookmark(idOf("A"), "   ")).toBe(false);
    expect(places.renameBookmark("missing", "X")).toBe(false);
    expect(titles(places.bookmarks())).toEqual(["A", ["Things", ["Bee", ["Inner", ["C"]]]], "D"]);
    expect(places.search("bee")[0]?.title).toBe("Bee");
  });

  test("adds a folder at the end of the bar or inside a folder", () => {
    expect(places.addBookmarkFolder("New", null)).not.toBeNull();
    expect(places.addBookmarkFolder("Nested", idOf("Folder"))).not.toBeNull();
    expect(places.addBookmarkFolder("Nope", idOf("A"))).toBeNull();
    expect(places.addBookmarkFolder(" ", null)).toBeNull();
    expect(titles(places.bookmarks())).toEqual([
      "A",
      ["Folder", ["B", ["Inner", ["C"]], ["Nested", []]]],
      "D",
      ["New", []],
    ]);
  });

  test("moves a bookmark along the bar, into a folder and back out", () => {
    expect(places.moveBookmark(idOf("D"), null, idOf("A"))).toBe(true);
    expect(titles(places.bookmarks())).toEqual(["D", "A", ["Folder", ["B", ["Inner", ["C"]]]]]);
    expect(places.moveBookmark(idOf("A"), idOf("Inner"), null)).toBe(true);
    expect(places.moveBookmark(idOf("C"), null, null)).toBe(true);
    expect(titles(places.bookmarks())).toEqual(["D", ["Folder", ["B", ["Inner", ["A"]]]], "C"]);
  });

  test("refuses to move a folder into itself or below itself", () => {
    expect(places.moveBookmark(idOf("Folder"), idOf("Folder"), null)).toBe(false);
    expect(places.moveBookmark(idOf("Folder"), idOf("Inner"), null)).toBe(false);
    expect(places.moveBookmark(idOf("A"), idOf("D"), null)).toBe(false);
    expect(places.moveBookmark("missing", null, null)).toBe(false);
    expect(titles(places.bookmarks())).toEqual(["A", ["Folder", ["B", ["Inner", ["C"]]]], "D"]);
  });

  test("an edited bookmark stays when Chrome is imported again, and edits survive a restart", () => {
    places.renameBookmark(idOf("A"), "Mine");
    places.moveBookmark(idOf("Inner"), null, null);
    places.importBookmarks([{ title: "Fresh", url: "https://example.com/fresh" }]);
    expect(titles(new BrowserPlaces(file).bookmarks())).toEqual([
      "Mine",
      ["Inner", ["C"]],
      "Fresh",
    ]);
  });

  test("deletes a bookmark inside a folder", () => {
    expect(places.removeBookmark(idOf("C"))).toBe(true);
    expect(titles(places.bookmarks())).toEqual(["A", ["Folder", ["B", ["Inner", []]]], "D"]);
  });
});

describe("dropping a bookmark on the bar", () => {
  const bar: BrowserBookmark[] = [
    { id: "a", title: "A", url: "https://example.com/a" },
    { id: "f", title: "F", children: [] },
    { id: "d", title: "D", url: "https://example.com/d" },
  ];

  test("a link takes drops on its halves, a folder also in its middle", () => {
    expect(dropWhere(false, 10, 100)).toBe("before");
    expect(dropWhere(false, 60, 100)).toBe("after");
    expect(dropWhere(true, 10, 100)).toBe("before");
    expect(dropWhere(true, 50, 100)).toBe("into");
    expect(dropWhere(true, 90, 100)).toBe("after");
  });

  test("gives the place the bookmark lands in", () => {
    expect(dropPlace(bar, "d", { id: "a", where: "before" })).toEqual({
      parentId: null,
      beforeId: "a",
    });
    expect(dropPlace(bar, "a", { id: "f", where: "after" })).toEqual({
      parentId: null,
      beforeId: "d",
    });
    expect(dropPlace(bar, "a", { id: "d", where: "after" })).toEqual({
      parentId: null,
      beforeId: null,
    });
    expect(dropPlace(bar, "a", { id: "f", where: "into" })).toEqual({
      parentId: "f",
      beforeId: null,
    });
    expect(dropPlace(bar, "a", null)).toEqual({ parentId: null, beforeId: null });
  });

  test("a drop that leaves the bookmark where it is does nothing", () => {
    expect(dropPlace(bar, "a", { id: "a", where: "after" })).toBeNull();
    expect(dropPlace(bar, "f", { id: "a", where: "after" })).toBeNull();
    expect(dropPlace(bar, "a", { id: "f", where: "before" })).toBeNull();
  });
});

describe("dropping a bookmark inside a folder menu", () => {
  const tree: BrowserBookmark[] = [
    { id: "a", title: "A", url: "https://example.com/a" },
    {
      id: "f",
      title: "F",
      children: [
        { id: "b", title: "B", url: "https://example.com/b" },
        { id: "g", title: "G", children: [{ id: "c", title: "C", url: "https://example.com/c" }] },
        { id: "e", title: "E", url: "https://example.com/e" },
      ],
    },
  ];

  test("reorders within the folder the target is in", () => {
    expect(dropPlace(tree, "e", { id: "b", where: "before" })).toEqual({
      parentId: "f",
      beforeId: "b",
    });
    expect(dropPlace(tree, "b", { id: "e", where: "after" })).toEqual({
      parentId: "f",
      beforeId: null,
    });
    expect(dropPlace(tree, "b", { id: "g", where: "before" })).toBeNull();
  });

  test("moves between the bar and nested folders", () => {
    expect(dropPlace(tree, "a", { id: "c", where: "after" })).toEqual({
      parentId: "g",
      beforeId: null,
    });
    expect(dropPlace(tree, "c", { id: "a", where: "before" })).toEqual({
      parentId: null,
      beforeId: "a",
    });
    expect(dropPlace(tree, "c", { id: "f", where: "into" })).toEqual({
      parentId: "f",
      beforeId: null,
    });
  });

  test("a folder is not dropped into itself or what it holds", () => {
    expect(dropPlace(tree, "f", { id: "c", where: "before" })).toBeNull();
    expect(dropPlace(tree, "f", { id: "g", where: "into" })).toBeNull();
    expect(dropPlace(tree, "g", { id: "g", where: "into" })).toBeNull();
    expect(dropPlace(tree, "a", { id: "missing", where: "before" })).toBeNull();
  });

  test("names the folders on the way to a bookmark", () => {
    expect(bookmarkPath(tree, "c")?.map((node) => node.id)).toEqual(["f", "g", "c"]);
    expect(bookmarkPath(tree, "missing")).toBeNull();
  });
});
