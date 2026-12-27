import { moveTabToZone } from "@/state/operations/dnd";
import { openTabInNewSplit } from "@/state/operations/tabs";
import { useLayoutStore } from "@/state/stores/layout";
import { findLeaf } from "@/state/stores/layout/helpers";
import type { SplitOrientation } from "@/state/stores/layout/types";
import { type Tab, useTabsStore } from "@/state/stores/tabs";
import { requestTabFocus } from "./tab-focus";
import { openTerminal } from "./terminal";

const OPENS_AGAIN = new Set<Tab["type"]>(["editor", "editor.diff", "git.commit", "terminal"]);

export function canSplitTab(type: Tab["type"], tabsInGroup: number): boolean {
  return OPENS_AGAIN.has(type) || tabsInGroup > 1;
}

export function splitTab(
  workspaceId: string,
  groupId: string,
  tabId: string,
  orientation: SplitOrientation,
): void {
  const layout = useLayoutStore.getState().byWorkspace[workspaceId];
  const leaf = layout ? findLeaf(layout.root, groupId) : null;
  const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
  if (!leaf || !tab || !canSplitTab(tab.type, leaf.tabIds.length)) return;

  if (tab.type === "terminal") {
    const { cwd, shell, profile } = tab.props;
    openTerminal(
      { workspaceId, cwd, shell, ...(profile === undefined ? {} : { profile }) },
      { groupId, newSplit: { orientation, side: "after" } },
    );
    return;
  }

  if (tab.type === "editor" || tab.type === "editor.diff" || tab.type === "git.commit") {
    useLayoutStore.getState().setActiveGroup(workspaceId, groupId);
    requestTabFocus(openTabInNewSplit(workspaceId, tab, orientation, "after").tabId);
    return;
  }

  const zone = orientation === "horizontal" ? "right" : "bottom";
  if (moveTabToZone(workspaceId, tabId, { groupId, zone })) requestTabFocus(tabId);
}
