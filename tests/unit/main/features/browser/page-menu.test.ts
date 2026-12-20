import { describe, expect, test } from "bun:test";
import {
  type PageMenuParams,
  pageMenuItems,
} from "../../../../../src/main/features/browser/page-menu-items";

const NO_EDIT = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canSelectAll: false,
  canDelete: false,
  canEditRichly: false,
};

function params(over: Partial<PageMenuParams> = {}): PageMenuParams {
  return {
    linkURL: "",
    srcURL: "",
    mediaType: "none",
    selectionText: "",
    isEditable: false,
    editFlags: NO_EDIT,
    misspelledWord: "",
    dictionarySuggestions: [],
    ...over,
  };
}

const NAV = { canGoBack: true, canGoForward: false };
const key = (name: string) => name;

function labels(items: ReturnType<typeof pageMenuItems>): string[] {
  return items.map((entry) => (entry.type === "separator" ? "-" : entry.label));
}

describe("pageMenuItems", () => {
  test("a plain page gets navigation, print and inspect", () => {
    const items = pageMenuItems(params(), NAV, key);
    expect(labels(items)).toEqual(["back", "forward", "reload", "-", "print", "-", "inspect"]);
    expect(items[0]).toMatchObject({ enabled: true });
    expect(items[1]).toMatchObject({ enabled: false });
  });

  test("a link opens in a new tab or copies its address", () => {
    const items = pageMenuItems(params({ linkURL: "https://example.com/a" }), NAV, key);
    expect(labels(items)).toEqual(["openLink", "openLinkPrivate", "copyLink", "-", "inspect"]);
    expect(items[1]).toMatchObject({
      action: { kind: "openTab", url: "https://example.com/a", private: true },
    });
    expect(items[0]).toMatchObject({ action: { kind: "openTab", url: "https://example.com/a" } });
  });

  test("a private tab does not offer a private tab", () => {
    const items = pageMenuItems(
      params({ linkURL: "https://example.com/a" }),
      { ...NAV, private: true },
      key,
    );
    expect(labels(items)).toEqual(["openLink", "copyLink", "-", "inspect"]);
  });

  test("a link that is not a web address gets no link items", () => {
    const items = pageMenuItems(params({ linkURL: "javascript:void(0)" }), NAV, key);
    expect(labels(items)).not.toContain("openLink");
  });

  test("an image inside a link gets both groups", () => {
    const items = pageMenuItems(
      params({
        linkURL: "https://example.com/a",
        srcURL: "https://example.com/a.png",
        mediaType: "image",
      }),
      NAV,
      key,
    );
    expect(labels(items)).toEqual([
      "openLink",
      "openLinkPrivate",
      "copyLink",
      "-",
      "openImage",
      "saveImage",
      "copyImage",
      "copyImageAddress",
      "-",
      "inspect",
    ]);
  });

  test("an inline image can only be copied", () => {
    const items = pageMenuItems(
      params({ srcURL: "data:image/png;base64,AAAA", mediaType: "image" }),
      NAV,
      key,
    );
    expect(labels(items)).toEqual(["copyImage", "-", "inspect"]);
  });

  test("selected text can be copied", () => {
    const items = pageMenuItems(params({ selectionText: "hello" }), NAV, key);
    expect(labels(items)).toEqual(["copy", "-", "inspect"]);
  });

  test("a text field gets edit items that follow what is possible", () => {
    const items = pageMenuItems(
      params({ isEditable: true, editFlags: { ...NO_EDIT, canPaste: true, canSelectAll: true } }),
      NAV,
      key,
    );
    expect(labels(items)).toEqual([
      "undo",
      "redo",
      "-",
      "cut",
      "copy",
      "paste",
      "selectAll",
      "-",
      "inspect",
    ]);
    const enabled = items.flatMap((entry) =>
      entry.type === "item" && entry.enabled ? [entry.label] : [],
    );
    expect(enabled).toEqual(["paste", "selectAll", "inspect"]);
  });

  test("a misspelled word lists at most five suggestions first", () => {
    const items = pageMenuItems(
      params({
        isEditable: true,
        misspelledWord: "helo",
        dictionarySuggestions: ["hello", "help", "held", "hero", "halo", "helot"],
      }),
      NAV,
      key,
    );
    expect(labels(items).slice(0, 7)).toEqual([
      "hello",
      "help",
      "held",
      "hero",
      "halo",
      "addToDictionary",
      "-",
    ]);
    expect(items[0]).toMatchObject({ action: { kind: "replaceMisspelling", word: "hello" } });
  });
});
