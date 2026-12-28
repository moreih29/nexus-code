import type { SessionPhase } from "../agent-sessions/model";
import { matchesQuery } from "../agent-sessions/rows";
import { type SessionTreeNode, treeSessions } from "../agent-sessions/session-tree";

export interface ListedWorkspace {
  readonly id: string;
  readonly parentId?: string;
}

export interface ListEntry {
  readonly node: SessionTreeNode;
  readonly shell?: true;
}

export interface SectionsInput {
  readonly workspaces: readonly ListedWorkspace[];
  readonly entries: readonly ListEntry[];
  readonly query: string;
  readonly canStart: boolean;
  readonly inPanel: (key: string) => boolean;
  readonly busy: (key: string) => boolean;
  readonly folded: (workspaceId: string) => boolean;
  readonly worktreesOpen: (workspaceId: string) => boolean;
  readonly terminalsOpen: (workspaceId: string) => boolean;
  readonly reordering?: string;
}

export interface WorkspaceSection {
  readonly id: string;
  readonly rootId: string | undefined;
  readonly rows: readonly SessionTreeNode[];
  readonly shells: readonly SessionTreeNode[];
  readonly folded: boolean;
  readonly rootFolded: boolean;
  readonly hidden: number;
  readonly quietWorktrees: number;
  readonly counts: Readonly<Record<SessionPhase, number>>;
}

type Draft = {
  -readonly [K in keyof WorkspaceSection]: WorkspaceSection[K];
} & { counts: Record<SessionPhase, number>; shown: boolean };

export function workspaceSections({
  workspaces,
  entries,
  query,
  canStart,
  inPanel,
  busy,
  folded,
  worktreesOpen,
  terminalsOpen,
  reordering,
}: SectionsInput): readonly WorkspaceSection[] {
  const searching = query.trim() !== "";
  const known = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const slots = new Map<string, { rows: SessionTreeNode[]; shells: SessionTreeNode[] }>(
    workspaces.map(({ id }) => [id, { rows: [], shells: [] }]),
  );
  const hosts = new Set<string>();
  for (const { node, shell } of entries) {
    const { workspaceId, key } = node.session;
    const slot = slots.get(workspaceId) ?? { rows: [], shells: [] };
    slots.set(workspaceId, slot);
    if (!shell || (searching ? matchesQuery(node.session, query) : inPanel(key)))
      slot.rows.push(node);
    else if (!searching) slot.shells.push(node);
    for (const child of treeSessions(node.children))
      if (child.workspaceId !== workspaceId) hosts.add(child.workspaceId);
  }

  const rootOf = (id: string): string | undefined => {
    const parentId = known.get(id)?.parentId;
    const parent = parentId === undefined ? undefined : known.get(parentId);
    return parent && parent.parentId === undefined ? parent.id : undefined;
  };
  const eligible = new Set<string>();
  for (const [id, { rows, shells }] of slots) {
    const workspace = known.get(id);
    const root = rootOf(id);
    const placed = workspace && (workspace.parentId === undefined || root !== undefined);
    const kept = !searching && placed && (canStart || (root !== undefined && hosts.has(id)));
    if (rows.length === 0 && shells.length === 0 && !kept) continue;
    if (root !== undefined) eligible.add(root);
    eligible.add(id);
  }

  const drafts = new Map<string, Draft>();
  for (const id of slots.keys()) {
    if (!eligible.has(id)) continue;
    drafts.set(id, {
      id,
      rootId: rootOf(id),
      rows: [],
      shells: [],
      folded: false,
      rootFolded: false,
      hidden: 0,
      quietWorktrees: 0,
      counts: { attention: 0, running: 0, done: 0, idle: 0 },
      shown: true,
    });
  }

  const active = (node: SessionTreeNode) =>
    node.group !== "idle" ||
    treeSessions([node]).some(
      ({ key, limitWait }) => limitWait !== undefined || busy(key) || inPanel(key),
    );
  for (const [id, draft] of drafts) {
    const { rows, shells } = slots.get(id) ?? { rows: [], shells: [] };
    const root = draft.rootId === undefined ? undefined : drafts.get(draft.rootId);
    const family = root ?? draft;
    for (const session of treeSessions(rows)) family.counts[session.phase]++;

    const foldable = !searching && reordering !== id;
    draft.folded = foldable && folded(id);
    draft.rootFolded = foldable && root !== undefined && folded(root.id);
    if (draft.folded || draft.rootFolded) {
      draft.rows = rows.filter((node) => node.group !== "idle");
      const owner = draft.rootFolded ? family : draft;
      for (const node of rows) if (node.group === "idle") owner.hidden += node.count + 1;
      if (terminalsOpen(id)) owner.hidden += shells.length;
    } else {
      draft.rows = rows;
      draft.shells = shells;
    }

    if (draft.rootFolded) draft.shown = draft.rows.length > 0;
    else if (root && foldable && ![...rows, ...shells].some(active)) {
      root.quietWorktrees++;
      draft.shown = worktreesOpen(root.id);
    }
  }
  return [...drafts.values()]
    .filter(({ shown }) => shown)
    .map(({ shown: _shown, ...section }) => section);
}
