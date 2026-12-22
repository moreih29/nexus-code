import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserPlaces } from "../../../../../src/main/features/browser/places";
import { visitsByDay } from "../../../../../src/renderer/components/editor/browser/history-button";

let root: string;
let places: BrowserPlaces;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "places-history-"));
  places = new BrowserPlaces(path.join(root, "places.json"));
  places.visit("https://example.com/old", "Old page", 1000);
  places.visit("https://example.com/new", "New page", 3000);
  places.visit("https://example.org/mid", "Middle", 2000);
});

afterEach(() => {
  places.flush();
});

describe("browser history", () => {
  test("lists visited pages, the latest first", () => {
    expect(places.history("")).toEqual([
      { url: "https://example.com/new", title: "New page", visitedAt: 3000 },
      { url: "https://example.org/mid", title: "Middle", visitedAt: 2000 },
      { url: "https://example.com/old", title: "Old page", visitedAt: 1000 },
    ]);
    expect(places.history("", 1)).toHaveLength(1);
  });

  test("searches the address and the title with every word", () => {
    expect(places.history("example.com page").map((visit) => visit.title)).toEqual([
      "New page",
      "Old page",
    ]);
    expect(places.history("MIDDLE").map((visit) => visit.url)).toEqual(["https://example.org/mid"]);
    expect(places.history("nothing")).toEqual([]);
  });

  test("leaves out a bookmark that was never visited", () => {
    places.setBookmarked("https://example.net/", "Saved", true);
    expect(places.history("example.net")).toEqual([]);
  });

  test("removes one page and keeps it as a bookmark when it is one", () => {
    places.setBookmarked("https://example.com/new", "New page", true);
    expect(places.removeVisit("https://example.com/new")).toBe(true);
    expect(places.removeVisit("https://example.com/old")).toBe(true);
    expect(places.removeVisit("https://example.com/old")).toBe(false);
    expect(places.history("").map((visit) => visit.title)).toEqual(["Middle"]);
    expect(places.counts()).toEqual({ bookmarks: 1, visits: 1 });
    expect(places.search("new")).toHaveLength(1);
  });

  test("clears what was visited since a time and keeps bookmarks", () => {
    places.setBookmarked("https://example.com/new", "New page", true);
    expect(places.clearVisits(2000)).toBe(2);
    expect(places.history("").map((visit) => visit.title)).toEqual(["Old page"]);
    expect(places.clearVisits(0)).toBe(1);
    expect(places.history("")).toEqual([]);
    expect(places.bookmarks()).toHaveLength(1);
    const again = new BrowserPlaces(path.join(root, "places.json"));
    expect(again.history("")).toEqual([]);
    expect(again.bookmarks()).toHaveLength(1);
  });
});

describe("a places file that cannot be read", () => {
  const damaged = '{"places":[{"url":"https://example.com/';

  test("is kept when a new bookmark is saved", () => {
    const file = path.join(root, "damaged.json");
    fs.writeFileSync(file, damaged);
    const reopened = new BrowserPlaces(file);
    expect(reopened.setBookmarked("https://example.net/", "Saved", true)).toBe(true);
    expect(fs.readFileSync(`${file}.unreadable`, "utf8")).toBe(damaged);
    expect(new BrowserPlaces(file).bookmarks()).toHaveLength(1);
    reopened.clear();
    expect(fs.existsSync(`${file}.unreadable`)).toBe(false);
  });

  test("is removed with the whole history", () => {
    const file = path.join(root, "damaged.json");
    fs.writeFileSync(file, damaged);
    const reopened = new BrowserPlaces(file);
    reopened.visit("https://example.com/a", "A", 1000);
    reopened.clearVisits(0);
    expect(fs.readFileSync(file, "utf8")).not.toContain("example.com");
    expect(fs.existsSync(`${file}.unreadable`)).toBe(false);
  });
});

describe("visitsByDay", () => {
  test("groups visits under the day they were made", () => {
    const day = 86_400_000;
    const noon = new Date(2026, 0, 10, 12).getTime();
    const days = visitsByDay(
      [
        { url: "https://example.com/a", title: "A", visitedAt: noon },
        { url: "https://example.com/b", title: "B", visitedAt: noon - 1000 },
        { url: "https://example.com/c", title: "C", visitedAt: noon - day },
      ],
      "en",
    );
    expect(days.map((group) => group.visits.length)).toEqual([2, 1]);
    expect(days[0]?.label).toContain("January 10");
  });
});
