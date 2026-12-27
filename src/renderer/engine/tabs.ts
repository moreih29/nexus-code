import type { SplitLeaf } from "./types";

export function activateTab(leaf: SplitLeaf, tabId: string, tabIds = leaf.tabIds): SplitLeaf {
  if (leaf.activeTabId === tabId) return { ...leaf, tabIds };

  const previousTabIds = leaf.previousTabIds?.filter((id) => id !== tabId) ?? [];
  if (leaf.activeTabId !== null) previousTabIds.unshift(leaf.activeTabId);
  return { ...leaf, tabIds, activeTabId: tabId, previousTabIds };
}

export function keepTabs(
  tabIds: readonly string[],
  activeTabId: string | null,
  kept: (tabId: string) => boolean,
): Pick<SplitLeaf, "tabIds" | "activeTabId"> {
  const left = tabIds.filter(kept);
  if (activeTabId === null || left.includes(activeTabId)) return { tabIds: left, activeTabId };
  const at = tabIds.indexOf(activeTabId);
  const before = at < 0 ? undefined : tabIds.slice(0, at).findLast(kept);
  return { tabIds: left, activeTabId: before ?? left[0] ?? null };
}

export function removeTab(leaf: SplitLeaf, tabId: string, fallback: "left" | "right"): SplitLeaf {
  const tabIds = leaf.tabIds.filter((id) => id !== tabId);
  const previousTabIds = leaf.previousTabIds?.filter((id) => id !== tabId) ?? [];
  let activeTabId = leaf.activeTabId;
  if (activeTabId === tabId) {
    const index = leaf.tabIds.indexOf(tabId);
    const left = leaf.tabIds[index - 1];
    const right = leaf.tabIds[index + 1];
    activeTabId =
      previousTabIds.shift() ?? (fallback === "left" ? (left ?? right) : (right ?? left)) ?? null;
  }
  if (activeTabId !== null && !tabIds.includes(activeTabId)) activeTabId = tabIds[0] ?? null;
  return { ...leaf, tabIds, activeTabId, previousTabIds };
}
