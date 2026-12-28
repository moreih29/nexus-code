import type { ReactNode } from "react";
import type { SessionTreeNode } from "../../services/agent-sessions/session-tree";
import { leafHolding } from "../../services/agent-view/layout";
import {
  type ListEntry,
  type ListedWorkspace,
  type WorkspaceSection,
  workspaceSections,
} from "../../services/agent-view/workspace-sections";
import { useAgentViewStore } from "../../state/stores/agent-view";
import { cn } from "../../utils/cn";
import {
  hoverWorkspaceReorder,
  leaveWorkspaceReorder,
  type SessionReorder,
  useSessionReordering,
} from "./session-drop";
import { HungTerminals, type WorkspaceHeadingState } from "./workspace-heading";

type FoldPart = "worktrees" | "terminals";
export type WorkspaceFoldKey = (workspaceId: string, part?: FoldPart) => string;

export interface SectionSource {
  readonly deviceId?: string;
  readonly workspaces: readonly ListedWorkspace[];
  readonly entries: readonly ListEntry[];
  readonly query: string;
  readonly canStart: boolean;
  readonly busy: (key: string) => boolean;
  readonly foldKey: WorkspaceFoldKey;
}

export function useWorkspaceSections({
  deviceId,
  foldKey,
  ...source
}: SectionSource): readonly WorkspaceSection[] {
  const folds = useAgentViewStore((s) => s.folded);
  const root = useAgentViewStore((s) => s.root);
  const reordering = useSessionReordering(deviceId)?.workspaceId;
  return workspaceSections({
    ...source,
    inPanel: (key) => leafHolding(root, key) !== null,
    folded: (id) => folds.has(foldKey(id)),
    worktreesOpen: (id) => folds.has(foldKey(id, "worktrees")),
    terminalsOpen: (id) => folds.has(foldKey(id, "terminals")),
    reordering,
  });
}

export function WorkspaceSections({
  sections,
  deviceId,
  foldKey,
  nameOf,
  reorderOf,
  renderHeading,
  renderBranch,
}: {
  sections: readonly WorkspaceSection[];
  deviceId?: string;
  foldKey: WorkspaceFoldKey;
  nameOf: (workspaceId: string) => string;
  reorderOf: (section: WorkspaceSection) => SessionReorder | undefined;
  renderHeading: (state: WorkspaceHeadingState) => ReactNode;
  renderBranch: (
    node: SessionTreeNode,
    section: WorkspaceSection,
    reorder?: SessionReorder,
  ) => ReactNode;
}) {
  const folds = useAgentViewStore((s) => s.folded);
  const toggle = (id: string, part?: FoldPart) => () =>
    useAgentViewStore.getState().toggleFolded(foldKey(id, part));
  const disclosure = (id: string, part: FoldPart, count: number) =>
    count > 0 ? { count, open: folds.has(foldKey(id, part)), toggle: toggle(id, part) } : undefined;
  return sections.map((section) => {
    const { id, rootId, folded, rootFolded, hidden, quietWorktrees, counts, rows, shells } =
      section;
    const worktree = rootId !== undefined;
    const reorder = reorderOf(section);
    const terminals = disclosure(id, "terminals", shells.length);
    return (
      <section
        key={id}
        aria-label={nameOf(id)}
        onDragLeave={(event) => leaveWorkspaceReorder(event, deviceId, id)}
        className={cn(
          "flex flex-col",
          worktree ? "ml-3 border-border border-l pl-0.5" : "mt-1 not-first:mt-2",
        )}
        data-testid="workspace-section"
        data-task={worktree ? "" : undefined}
      >
        {renderHeading({
          workspaceId: id,
          worktree,
          fold: rootFolded ? undefined : { folded, hidden, toggle: toggle(id) },
          counts: worktree ? undefined : counts,
          worktrees: folded ? undefined : disclosure(id, "worktrees", quietWorktrees),
          terminals,
          onDragOver: reorder ? (event) => hoverWorkspaceReorder(event, id, deviceId) : undefined,
        })}
        {terminals?.open && (
          <HungTerminals
            rows={shells.map((node) => ({
              key: node.session.key,
              row: renderBranch(node, section),
            }))}
          />
        )}
        {rows.map((node) => renderBranch(node, section, reorder))}
      </section>
    );
  });
}
