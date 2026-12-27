import type { SplitNode } from "@/engine";
import { Grid } from "@/engine";
import { keepTabs } from "@/engine/tabs";

export function sanitize(root: SplitNode, knownTabIds: Set<string>): SplitNode {
  const stripped = stripDanglingTabs(root, knownTabIds);
  return Grid.collapseEmptyLeaves(stripped);
}

export function stripDanglingTabs(tree: SplitNode, knownTabIds: Set<string>): SplitNode {
  if (tree.kind === "leaf") {
    return {
      kind: "leaf",
      id: tree.id,
      ...keepTabs(tree.tabIds, tree.activeTabId, (tabId) => knownTabIds.has(tabId)),
    };
  }
  return {
    ...tree,
    first: stripDanglingTabs(tree.first, knownTabIds),
    second: stripDanglingTabs(tree.second, knownTabIds),
  };
}
