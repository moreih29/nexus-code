import { COMMANDS } from "../../../shared/keybindings/commands";
import { registerCommand } from "../../commands/registry";
import { type Direction, Grid } from "../../engine";
import { closeGroupWithConfirm } from "../../services/editor/save/close-tab";
import { splitTab } from "../../services/split-tab";
import { requestTabFocus } from "../../services/tab-focus";
import { useActiveStore } from "../../state/stores/active";
import { useLayoutStore } from "../../state/stores/layout";

function splitActiveGroup(orientation: "horizontal" | "vertical"): void {
  const wsId = useActiveStore.getState().activeWorkspaceId;
  if (!wsId) return;
  const layout = useLayoutStore.getState().byWorkspace[wsId];
  if (!layout) return;
  const activeLeaf = Grid.findLeaf(layout.root, layout.activeGroupId);
  if (!activeLeaf?.activeTabId) return;
  splitTab(wsId, activeLeaf.id, activeLeaf.activeTabId, orientation);
}

function moveFocus(direction: Direction): void {
  const wsId = useActiveStore.getState().activeWorkspaceId;
  if (!wsId) return;
  const layout = useLayoutStore.getState().byWorkspace[wsId];
  if (!layout) return;
  const nextLeaf = Grid.adjacentLeaf(layout.root, layout.activeGroupId, direction);
  if (!nextLeaf) return;

  useLayoutStore.getState().setActiveGroup(wsId, nextLeaf.id);
  if (nextLeaf.activeTabId) requestTabFocus(nextLeaf.activeTabId);
}

export function registerGroupCommands(): Array<() => void> {
  return [
    registerCommand(COMMANDS.groupSplitRight, () => splitActiveGroup("horizontal")),
    registerCommand(COMMANDS.groupSplitDown, () => splitActiveGroup("vertical")),
    registerCommand(COMMANDS.groupClose, async () => {
      const wsId = useActiveStore.getState().activeWorkspaceId;
      if (!wsId) return;
      const layout = useLayoutStore.getState().byWorkspace[wsId];
      if (!layout) return;
      await closeGroupWithConfirm(wsId, layout.activeGroupId);
    }),
    registerCommand(COMMANDS.groupFocusLeft, () => moveFocus("left")),
    registerCommand(COMMANDS.groupFocusRight, () => moveFocus("right")),
    registerCommand(COMMANDS.groupFocusUp, () => moveFocus("up")),
    registerCommand(COMMANDS.groupFocusDown, () => moveFocus("down")),
  ];
}
