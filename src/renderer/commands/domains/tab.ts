import { COMMANDS } from "../../../shared/keybindings/commands";
import { registerCommand } from "../../commands/registry";
import { closeAllTabs, closeOtherTabs, closeSavedTabs } from "../../services/editor/save/close-tab";
import { requestTabFocus } from "../../services/tab-focus";
import { toggleTabPin } from "../../state/operations";
import { useLayoutStore } from "../../state/stores/layout";
import { closeTabById, getActiveTabContext } from "../context";
import { runPeerTabCommand } from "./peer-workspace";

function cycleActiveTab(delta: 1 | -1): void {
  const ctx = getActiveTabContext();
  if (!ctx) {
    runPeerTabCommand(delta === 1 ? "next" : "previous");
    return;
  }
  const { tabIds } = ctx.leaf;
  if (tabIds.length < 2) return;

  const currentIndex = tabIds.indexOf(ctx.tabId);
  const nextIndex =
    currentIndex < 0
      ? delta === 1
        ? 0
        : tabIds.length - 1
      : (currentIndex + delta + tabIds.length) % tabIds.length;

  const tabId = tabIds[nextIndex];
  useLayoutStore.getState().setActiveTabInGroup({
    workspaceId: ctx.wsId,
    groupId: ctx.leaf.id,
    tabId,
    activateGroup: true,
  });
  requestTabFocus(tabId);
}

export function registerTabCommands(): Array<() => void> {
  return [
    registerCommand(COMMANDS.tabClose, () => {
      const ctx = getActiveTabContext();
      if (!ctx) {
        runPeerTabCommand("close");
        return;
      }
      void closeTabById(ctx.wsId, ctx.tabId);
    }),

    registerCommand(COMMANDS.tabCloseOthers, async () => {
      const ctx = getActiveTabContext();
      if (!ctx) {
        runPeerTabCommand("closeOthers");
        return;
      }
      await closeOtherTabs(ctx.wsId, ctx.leaf.tabIds, ctx.tabId);
    }),

    registerCommand(COMMANDS.tabCloseSaved, () => {
      const ctx = getActiveTabContext();
      if (!ctx) return;
      closeSavedTabs(ctx.wsId, ctx.leaf.tabIds);
    }),

    registerCommand(COMMANDS.tabCloseAll, async () => {
      const ctx = getActiveTabContext();
      if (!ctx) {
        runPeerTabCommand("closeAll");
        return;
      }
      await closeAllTabs(ctx.wsId, ctx.leaf.tabIds);
    }),

    registerCommand(COMMANDS.tabPinToggle, () => {
      const ctx = getActiveTabContext();
      if (!ctx) return;
      toggleTabPin(ctx.wsId, ctx.tabId);
    }),

    registerCommand(COMMANDS.tabFocusPrev, () => cycleActiveTab(-1)),
    registerCommand(COMMANDS.tabFocusNext, () => cycleActiveTab(1)),
  ];
}
