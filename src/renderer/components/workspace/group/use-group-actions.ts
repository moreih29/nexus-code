import {
  closeAllTabs,
  closeOtherTabs,
  closeSavedTabs,
  closeTabsToRight,
  closeTabWithConfirm,
} from "@/services/editor/save/close-tab";
import { splitTab } from "@/services/split-tab";

interface UseGroupActionsOptions {
  workspaceId: string;
  leafId: string;
  getContextTabId: () => string;
  getTabIds: () => string[];
  onSplit: () => void;
}

export function useGroupActions({
  workspaceId,
  leafId,
  getContextTabId,
  getTabIds,
  onSplit,
}: UseGroupActionsOptions) {
  function split(orientation: "horizontal" | "vertical") {
    onSplit();
    splitTab(workspaceId, leafId, getContextTabId(), orientation);
  }

  return {
    close: () => void closeTabWithConfirm(workspaceId, getContextTabId()),
    closeOthers: () => void closeOtherTabs(workspaceId, getTabIds(), getContextTabId()),
    closeAllToRight: () => void closeTabsToRight(workspaceId, getTabIds(), getContextTabId()),
    closeAll: () => void closeAllTabs(workspaceId, getTabIds()),
    closeSaved: () => closeSavedTabs(workspaceId, getTabIds()),
    splitRight: () => split("horizontal"),
    splitDown: () => split("vertical"),
  };
}
