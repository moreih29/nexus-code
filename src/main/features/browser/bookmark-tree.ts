export interface TreeNode<T> {
  id: string;
  children?: T[];
}

export function findNode<T extends TreeNode<T>>(tree: readonly T[], id: string): T | null {
  for (const node of tree) {
    if (node.id === id) return node;
    const inside = node.children ? findNode(node.children, id) : null;
    if (inside) return inside;
  }
  return null;
}

export function changedNode<T extends TreeNode<T>>(
  tree: readonly T[],
  id: string,
  change: (node: T) => T,
): T[] {
  return tree.map((node) => {
    if (node.id === id) return change(node);
    return node.children ? { ...node, children: changedNode(node.children, id, change) } : node;
  });
}

function without<T extends TreeNode<T>>(tree: readonly T[], id: string): T[] {
  const kept: T[] = [];
  for (const node of tree) {
    if (node.id === id) continue;
    kept.push(node.children ? { ...node, children: without(node.children, id) } : node);
  }
  return kept;
}

function placed<T extends TreeNode<T>>(siblings: readonly T[], node: T, beforeId: string | null) {
  const at = beforeId === null ? -1 : siblings.findIndex((sibling) => sibling.id === beforeId);
  if (at === -1) return [...siblings, node];
  return [...siblings.slice(0, at), node, ...siblings.slice(at)];
}

export function insertedNode<T extends TreeNode<T>>(
  tree: readonly T[],
  node: T,
  parentId: string | null,
  beforeId: string | null,
): T[] | null {
  if (parentId === null) return placed(tree, node, beforeId);
  const parent = findNode(tree, parentId);
  if (!parent?.children) return null;
  return changedNode(tree, parentId, (folder) => ({
    ...folder,
    children: placed(folder.children ?? [], node, beforeId),
  }));
}

export function movedNode<T extends TreeNode<T>>(
  tree: readonly T[],
  id: string,
  parentId: string | null,
  beforeId: string | null,
  taken: (node: T) => T,
): T[] | null {
  const node = findNode(tree, id);
  if (!node || beforeId === id || parentId === id) return null;
  if (parentId !== null && node.children && findNode(node.children, parentId)) return null;
  return insertedNode(without(tree, id), taken(node), parentId, beforeId);
}
