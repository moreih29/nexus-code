import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PlacesBook, placesFile } from "../../../../../src/main/features/browser/places-book";

let root: string;
let book: PlacesBook;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "places-book-"));
  book = new PlacesBook(root);
});

afterEach(() => {
  book.flush();
});

describe("places per browser profile", () => {
  test("each profile keeps its own bookmarks and history", () => {
    book.of(undefined).setBookmarked("https://example.com/", "Example", true);
    book.of("work0001").setBookmarked("https://example.org/", "Work", true);
    book.of("work0001").visit("https://example.org/page", "Page", 1000);

    expect(
      book
        .of(undefined)
        .bookmarks()
        .map((bookmark) => bookmark.url),
    ).toEqual(["https://example.com/"]);
    expect(
      book
        .of("work0001")
        .bookmarks()
        .map((bookmark) => bookmark.url),
    ).toEqual(["https://example.org/"]);
    expect(book.of(undefined).history("")).toEqual([]);
    expect(book.of("work0001").history("")).toHaveLength(1);
  });

  test("the default profile stays in the file it always used", () => {
    expect(placesFile(root, undefined)).toBe(path.join(root, "browser-places.json"));
    expect(placesFile(root, "work0001")).toBe(path.join(root, "browser-places-work0001.json"));
    book.of("work0001").setBookmarked("https://example.org/", "Work", true);
    expect(fs.existsSync(placesFile(root, "work0001"))).toBe(true);
    expect(fs.existsSync(placesFile(root, undefined))).toBe(false);
  });

  test("forgetting a profile removes its file and leaves the others", () => {
    book.of(undefined).setBookmarked("https://example.com/", "Example", true);
    book.of("work0001").setBookmarked("https://example.org/", "Work", true);
    book.forget("work0001");
    expect(fs.existsSync(placesFile(root, "work0001"))).toBe(false);
    expect(book.of("work0001").bookmarks()).toEqual([]);
    expect(book.of(undefined).bookmarks()).toHaveLength(1);
  });
});
