import type { MenuItemConstructorOptions, WebContents } from "electron";
import { tryGetMainT } from "../../i18n";
import { type PageMenuAction, pageMenuItems } from "./page-menu-items";

const ENGLISH: Readonly<Record<string, string>> = {
  addToDictionary: "Add to dictionary",
  openLink: "Open link in new tab",
  openLinkPrivate: "Open link in private tab",
  copyLink: "Copy link address",
  openImage: "Open image in new tab",
  saveImage: "Save image",
  copyImage: "Copy image",
  copyImageAddress: "Copy image address",
  undo: "Undo",
  redo: "Redo",
  cut: "Cut",
  copy: "Copy",
  paste: "Paste",
  selectAll: "Select all",
  back: "Back",
  forward: "Forward",
  reload: "Reload",
  print: "Print…",
  inspect: "Inspect",
};

function electron(): typeof import("electron") {
  return require("electron") as typeof import("electron");
}

function menuLabel(key: string): string {
  const t = tryGetMainT();
  return t ? t(`menu:page.${key}`) : (ENGLISH[key] ?? key);
}

export interface PageMenuHost {
  openTab(url: string, asPrivate: boolean): void;
  private: boolean;
  back(): void;
  forward(): void;
  reload(): void;
  print(): void;
  inspect(x: number, y: number): void;
  window(): Electron.BaseWindow | null;
}

export function runPageMenuAction(
  contents: WebContents,
  action: PageMenuAction,
  at: { x: number; y: number },
  host: PageMenuHost,
): void {
  switch (action.kind) {
    case "openTab":
      host.openTab(action.url, action.private === true);
      break;
    case "copyText":
      electron().clipboard.writeText(action.text);
      break;
    case "saveUrl":
      contents.downloadURL(action.url);
      break;
    case "copyImage":
      contents.copyImageAt(at.x, at.y);
      break;
    case "replaceMisspelling":
      contents.replaceMisspelling(action.word);
      break;
    case "addToDictionary":
      contents.session.addWordToSpellCheckerDictionary(action.word);
      break;
    case "edit":
      contents[action.command]();
      break;
    case "back":
      host.back();
      break;
    case "forward":
      host.forward();
      break;
    case "reload":
      host.reload();
      break;
    case "print":
      host.print();
      break;
    case "inspect":
      host.inspect(at.x, at.y);
      break;
  }
}

const hosts = new WeakMap<WebContents, PageMenuHost>();

const held = new WeakMap<WebContents, number>();

export function holdPageMenu(contents: WebContents): () => void {
  held.set(contents, (held.get(contents) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    held.set(contents, (held.get(contents) ?? 1) - 1);
  };
}

export function installPageMenu(contents: WebContents, host: PageMenuHost): void {
  const installed = hosts.has(contents);
  hosts.set(contents, host);
  if (installed) return;
  contents.on("context-menu", (_event, params) => {
    const host = hosts.get(contents);
    if (!host || (held.get(contents) ?? 0) > 0) return;
    const at = { x: params.x, y: params.y };
    const template = pageMenuItems(
      params,
      {
        canGoBack: contents.navigationHistory.canGoBack(),
        canGoForward: contents.navigationHistory.canGoForward(),
        private: host.private,
      },
      menuLabel,
    ).map(
      (entry): MenuItemConstructorOptions =>
        entry.type === "separator"
          ? { type: "separator" }
          : {
              label: entry.label,
              enabled: entry.enabled,
              click: () => {
                if (!contents.isDestroyed()) runPageMenuAction(contents, entry.action, at, host);
              },
            },
    );
    const window = host.window();
    electron()
      .Menu.buildFromTemplate(template)
      .popup(window ? { window } : {});
  });
}
