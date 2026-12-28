import i18next from "i18next";
import type { MenuItemSpec } from "@/components/ui/context-menu";
import { SHORTCUTS } from "@/keybindings/shortcut-labels";
import { revealInOSLabel } from "@/utils/reveal-label";
import { closeTabItems, copyPathItems, renameTabItem } from "../tabs/tab-menu-items";
import type { useGroupActions } from "./use-group-actions";

type GroupActions = ReturnType<typeof useGroupActions>;

export interface TabContextInfo {
  isPinned: boolean;
  isEditor: boolean;
  canRename: boolean;
  canSplit: boolean;
}

interface BuildOptions {
  context: TabContextInfo | null;
  actions: GroupActions;
  togglePin: () => void;
  copyPath: () => void;
  copyRelativePath: () => void;
  revealInFinder?: () => void;
  renameTab: () => void;
}

export function buildGroupTabBarMenuItems({
  context,
  actions,
  togglePin,
  copyPath,
  copyRelativePath,
  revealInFinder,
  renameTab,
}: BuildOptions): MenuItemSpec[] {
  if (!context) return [];

  const items: MenuItemSpec[] = [];

  const t = i18next.t.bind(i18next);

  items.push({
    kind: "item",
    label: context.isPinned ? t("tabBar.unpin_tab") : t("tabBar.pin_tab"),
    shortcut: SHORTCUTS.pinTab,
    onSelect: togglePin,
  });

  if (context.canRename) {
    items.push(renameTabItem(renameTab));
  }

  items.push({ kind: "separator" });

  items.push(
    ...closeTabItems({
      close: actions.close,
      closeOthers: actions.closeOthers,
      closeToRight: actions.closeAllToRight,
      closeSaved: actions.closeSaved,
      closeAll: actions.closeAll,
    }),
  );
  items.push({ kind: "separator" });

  items.push({
    kind: "item",
    label: t("tabBar.split_right"),
    shortcut: SHORTCUTS.splitRight,
    disabled: !context.canSplit,
    onSelect: actions.splitRight,
  });
  items.push({
    kind: "item",
    label: t("tabBar.split_down"),
    shortcut: SHORTCUTS.splitDown,
    disabled: !context.canSplit,
    onSelect: actions.splitDown,
  });

  if (context.isEditor) {
    items.push({ kind: "separator" });
    if (revealInFinder) {
      items.push({
        kind: "item",
        label: revealInOSLabel(),
        shortcut: SHORTCUTS.revealInOS,
        onSelect: revealInFinder,
      });
      items.push({ kind: "separator" });
    }
    items.push(...copyPathItems({ copyPath, copyRelativePath }));
  }

  return items;
}
