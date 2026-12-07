import i18next from "i18next";
import { basename } from "@/utils/path";
import type { SerializedTab } from "../../../shared/types/layout";

import { type CreateTabArgs, computeDisplayTitle, type Tab, type TabBase } from "./tab-types";

export function defaultTitle(args: CreateTabArgs): string {
  if (args.type === "terminal") return terminalTitle(1);
  if (args.type === "editor.diff") {
    if (args.props.oldRelPath) return `${args.props.oldRelPath} → ${args.props.relPath}`;
    return basename(args.props.relPath) || "Diff";
  }
  if (args.type === "git.commit") return `commit ${args.props.sha.slice(0, 7)}`;
  if (args.type === "untitled") return `Untitled-${args.props.untitledIndex}`;
  if (args.type === "claude") return i18next.t("common:chat.tab_title");
  if (args.type === "codex") return i18next.t("common:chat.codex.tab_title");
  if (args.type === "note") return args.props.title?.trim() || i18next.t("notes:panel.untitled");
  if (args.type === "browser") {
    if (!args.props.initialUrl) return "New Tab";
    try {
      return new URL(args.props.initialUrl).host || "New Tab";
    } catch {
      return "New Tab";
    }
  }
  return basename(args.props.filePath) || "Editor";
}

export function restoredTitles(
  tab: SerializedTab,
): Pick<TabBase, "title" | "defaultTitle" | "customTitle" | "processTitle"> {
  const chat = tab.type === "claude" || tab.type === "codex";
  const name = chat ? defaultTitle(tab) : (tab.defaultTitle ?? tab.title);
  const { customTitle } = tab;
  const older = tab.defaultTitle === undefined;
  const processTitle =
    older && chat ? (tab.title !== name ? tab.title : undefined) : tab.processTitle;
  return {
    defaultTitle: name,
    customTitle,
    processTitle,
    title: computeDisplayTitle({ defaultTitle: name, customTitle, processTitle }),
  };
}

export function terminalTitle(index: number): string {
  return index === 1
    ? i18next.t("common:terminal.default_title")
    : i18next.t("common:terminal.numbered_title", { index });
}

export function nextTerminalTitle(tabs: Record<string, Tab> | undefined): string {
  const used = new Set<string>();
  for (const tab of Object.values(tabs ?? {})) {
    if (tab.type === "terminal") used.add(tab.defaultTitle);
  }
  for (let index = 1; ; index++) {
    const title = terminalTitle(index);
    if (!used.has(title)) return title;
  }
}
