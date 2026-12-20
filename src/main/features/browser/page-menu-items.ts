import type { ContextMenuParams } from "electron";

export type PageMenuAction =
  | { kind: "openTab"; url: string; private?: boolean }
  | { kind: "copyText"; text: string }
  | { kind: "saveUrl"; url: string }
  | { kind: "copyImage" }
  | { kind: "replaceMisspelling"; word: string }
  | { kind: "addToDictionary"; word: string }
  | { kind: "edit"; command: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll" }
  | { kind: "back" }
  | { kind: "forward" }
  | { kind: "reload" }
  | { kind: "print" }
  | { kind: "inspect" };

export type PageMenuItem =
  | { type: "separator" }
  | { type: "item"; label: string; enabled: boolean; action: PageMenuAction };

export type PageMenuParams = Pick<
  ContextMenuParams,
  | "linkURL"
  | "srcURL"
  | "mediaType"
  | "selectionText"
  | "isEditable"
  | "editFlags"
  | "misspelledWord"
  | "dictionarySuggestions"
>;

export interface PageMenuState {
  canGoBack: boolean;
  canGoForward: boolean;
  private?: boolean;
}

type Label = (key: string) => string;

const WEB_URL = /^https?:\/\//i;
const MAX_SUGGESTIONS = 5;

export function pageMenuItems(
  params: PageMenuParams,
  state: PageMenuState,
  label: Label,
): PageMenuItem[] {
  const groups: PageMenuItem[][] = [];
  const item = (key: string, action: PageMenuAction, enabled = true): PageMenuItem => ({
    type: "item",
    label: label(key),
    enabled,
    action,
  });

  if (params.isEditable && params.misspelledWord) {
    groups.push([
      ...params.dictionarySuggestions.slice(0, MAX_SUGGESTIONS).map(
        (word): PageMenuItem => ({
          type: "item",
          label: word,
          enabled: true,
          action: { kind: "replaceMisspelling", word },
        }),
      ),
      item("addToDictionary", { kind: "addToDictionary", word: params.misspelledWord }),
    ]);
  }

  if (WEB_URL.test(params.linkURL)) {
    groups.push([
      item("openLink", { kind: "openTab", url: params.linkURL }),
      ...(state.private
        ? []
        : [item("openLinkPrivate", { kind: "openTab", url: params.linkURL, private: true })]),
      item("copyLink", { kind: "copyText", text: params.linkURL }),
    ]);
  }

  if (params.mediaType === "image" && params.srcURL) {
    groups.push([
      ...(WEB_URL.test(params.srcURL)
        ? [
            item("openImage", { kind: "openTab", url: params.srcURL }),
            item("saveImage", { kind: "saveUrl", url: params.srcURL }),
          ]
        : []),
      item("copyImage", { kind: "copyImage" }),
      ...(WEB_URL.test(params.srcURL)
        ? [item("copyImageAddress", { kind: "copyText", text: params.srcURL })]
        : []),
    ]);
  }

  if (params.isEditable) {
    const flags = params.editFlags;
    groups.push([
      item("undo", { kind: "edit", command: "undo" }, flags.canUndo),
      item("redo", { kind: "edit", command: "redo" }, flags.canRedo),
    ]);
    groups.push([
      item("cut", { kind: "edit", command: "cut" }, flags.canCut),
      item("copy", { kind: "edit", command: "copy" }, flags.canCopy),
      item("paste", { kind: "edit", command: "paste" }, flags.canPaste),
      item("selectAll", { kind: "edit", command: "selectAll" }, flags.canSelectAll),
    ]);
  } else if (params.selectionText.trim() !== "") {
    groups.push([item("copy", { kind: "edit", command: "copy" })]);
  }

  if (groups.length === 0) {
    groups.push([
      item("back", { kind: "back" }, state.canGoBack),
      item("forward", { kind: "forward" }, state.canGoForward),
      item("reload", { kind: "reload" }),
    ]);
    groups.push([item("print", { kind: "print" })]);
  }

  groups.push([item("inspect", { kind: "inspect" })]);

  return groups.flatMap((group, index) =>
    index === 0 ? group : [{ type: "separator" } as const, ...group],
  );
}
