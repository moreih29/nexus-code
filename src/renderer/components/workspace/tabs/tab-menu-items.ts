import i18next from "i18next";
import type { MenuItemSpec } from "@/components/ui/context-menu";
import { SHORTCUTS } from "@/keybindings/shortcut-labels";

export function renameTabItem(onSelect: () => void): MenuItemSpec {
  return { kind: "item", label: i18next.t("tabBar.rename_tab_menu"), onSelect };
}

export function closeTabItems(actions: {
  close: () => void;
  closeOthers: () => void;
  closeToRight: () => void;
  closeSaved?: () => void;
  closeAll: () => void;
}): MenuItemSpec[] {
  const t = i18next.t.bind(i18next);
  const items: MenuItemSpec[] = [
    {
      kind: "item",
      label: t("tabBar.close"),
      shortcut: SHORTCUTS.closeTab,
      onSelect: actions.close,
    },
    {
      kind: "item",
      label: t("tabBar.close_others"),
      shortcut: SHORTCUTS.closeOthers || undefined,
      onSelect: actions.closeOthers,
    },
    { kind: "item", label: t("tabBar.close_all_right"), onSelect: actions.closeToRight },
  ];
  if (actions.closeSaved) {
    items.push({
      kind: "item",
      label: t("tabBar.close_saved"),
      shortcut: SHORTCUTS.closeSaved,
      onSelect: actions.closeSaved,
    });
  }
  items.push({
    kind: "item",
    label: t("tabBar.close_all"),
    shortcut: SHORTCUTS.closeAll,
    onSelect: actions.closeAll,
  });
  return items;
}

export function copyPathItems(actions: {
  copyPath: () => void;
  copyRelativePath: () => void;
}): MenuItemSpec[] {
  return [
    {
      kind: "item",
      label: i18next.t("tabBar.copy_path"),
      shortcut: SHORTCUTS.copyPath,
      onSelect: actions.copyPath,
    },
    {
      kind: "item",
      label: i18next.t("tabBar.copy_relative_path"),
      shortcut: SHORTCUTS.copyRelativePath,
      onSelect: actions.copyRelativePath,
    },
  ];
}
