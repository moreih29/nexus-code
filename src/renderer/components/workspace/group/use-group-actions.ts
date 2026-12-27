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
}

export function useGroupActions({
  workspaceId,
  leafId,
  getContextTabId,
  getTabIds,
}: UseGroupActionsOptions) {
  return {
    close: () => void closeTabWithConfirm(workspaceId, getContextTabId()),
    closeOthers: () => void closeOtherTabs(workspaceId, getTabIds(), getContextTabId()),
    closeAllToRight: () => void closeTabsToRight(workspaceId, getTabIds(), getContextTabId()),
    closeAll: () => void closeAllTabs(workspaceId, getTabIds()),
    closeSaved: () => closeSavedTabs(workspaceId, getTabIds()),
    splitRight: () => splitTab(workspaceId, leafId, getContextTabId(), "horizontal"),
    splitDown: () => splitTab(workspaceId, leafId, getContextTabId(), "vertical"),
  };
}
