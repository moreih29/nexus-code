import type { MenuItemSpec } from "@/components/ui/context-menu";
import { closeTabItems, copyPathItems, renameTabItem } from "../workspace/tabs/tab-menu-items";

export function peerTabMenu({
  rename,
  paths,
  ...close
}: {
  rename?: () => void;
  paths?: Parameters<typeof copyPathItems>[0];
} & Parameters<typeof closeTabItems>[0]): MenuItemSpec[] {
  const separator: MenuItemSpec = { kind: "separator" };
  return [
    ...(rename ? [renameTabItem(rename), separator] : []),
    ...closeTabItems(close),
    ...(paths ? [separator, ...copyPathItems(paths)] : []),
  ];
}
