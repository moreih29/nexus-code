import { GitBranch, Plus } from "lucide-react";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
import type { ActivityByKey } from "@/services/agent-sessions/agents";
import type { SessionFamily } from "@/services/agent-sessions/model";
import {
  searchSessionTree,
  sessionTree,
  treeSessions,
} from "@/services/agent-sessions/session-tree";
import { type Agents, workspaceColor } from "@/services/agent-view/agents";
import { parseSessionKey } from "@/services/agent-view/layout";
import { orderSessions } from "@/services/agent-view/order";
import { showInAgentView } from "@/services/agent-view/show";
import {
  moveSessionRoot,
  type SidebarWorktree,
  workspaceTrees,
} from "@/services/agent-view/sidebar-tree";
import { openClaudeTab, openCodexTab } from "@/state/operations/tabs";
import { useAgentViewStore } from "@/state/stores/agent-view";
import { selectWorkspaceConnectionStatus, useWorkspacesStore } from "@/state/stores/workspaces";
import { cn } from "@/utils/cn";
import { locationLabel, type WorkspaceMeta } from "../../../shared/types/workspace";
import { HiddenSessionCount } from "../agent-list/session-status";
import { FoldChevron, StateSummary } from "../agent-list/session-tree-rows";
import { NewChatMenuItems } from "../agent-profiles/new-chat-menu";
import { ContextMenuRoot, ContextMenuTrigger } from "../ui/context-menu";
import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { IconButton } from "../ui/icon-button";
import { useContextMenuHandoff } from "../ui/use-context-menu-handoff";
import { WorkspaceMenuContent } from "../workbench/workspace-menu";
import { WorkspaceNameInput } from "../workbench/workspace-name-input";
import { useWorkspaceRename, useWorkspaceUpdate } from "../workbench/workspace-rename";
import { connectionStatusClassName } from "../workbench/workspace-row";
import { type GroupsProps, NoMatch } from "./agent-sidebar-empty";
import { SessionBranch } from "./agent-sidebar-item";
import {
  hoverWorkspaceReorder,
  leaveWorkspaceReorder,
  type SessionReorder,
  useSessionReordering,
} from "./session-drop";

export function WorkspaceGroups({
  agents,
  activity,
  query,
  remoteMatches,
}: GroupsProps & { remoteMatches: boolean }) {
  const order = useAgentViewStore((s) => s.order);
  const folded = useAgentViewStore((s) => s.folded);
  const reordering = useSessionReordering();

  const searching = query.trim() !== "";
  const tree = useMemo(
    () =>
      sessionTree(
        agents.families.flatMap((family) =>
          family.worktrees.flatMap((worktree) => worktree.sessions),
        ),
      ),
    [agents.families],
  );
  const roots = useMemo(() => searchSessionTree(tree, query), [tree, query]);
  const groups = useMemo(
    () => workspaceTrees(agents.families, roots, order, searching),
    [agents.families, roots, order, searching],
  );
  const { reorder } = useStableHandlers<{ reorder: SessionReorder }>({
    reorder(moved, target, edge) {
      const workspaceId = parseSessionKey(target)?.workspaceId;
      const placed = groups
        .flatMap(({ worktrees }) => worktrees)
        .find(({ worktree }) => worktree.workspace.id === workspaceId);
      if (!placed || !workspaceId) return;
      const view = useAgentViewStore.getState();
      const keys = orderSessions(placed.worktree.sessions, view.order[workspaceId]).map(
        (each) => each.key,
      );
      view.setOrder(
        workspaceId,
        moveSessionRoot(
          keys,
          placed.roots.map(({ session }) => session.key),
          moved,
          target,
          edge,
        ),
      );
    },
  });
  if (groups.length === 0) return remoteMatches ? null : <NoMatch />;

  return groups.map(({ family, worktrees }) => {
    const key = `workspace:${family.root.id}`;
    return (
      <FamilyGroup
        key={family.root.id}
        family={family}
        worktrees={worktrees}
        folded={!searching && folded.has(key)}
        folds={folded}
        searching={searching}
        agents={agents}
        reordering={reordering?.workspaceId}
        onToggle={() => useAgentViewStore.getState().toggleFolded(key)}
        activity={activity}
        onReorder={searching ? undefined : reorder}
      />
    );
  });
}

function FamilyGroup({
  family,
  worktrees,
  folded,
  folds,
  searching,
  agents,
  reordering,
  onToggle,
  activity,
  onReorder,
}: {
  family: SessionFamily;
  worktrees: readonly SidebarWorktree[];
  folded: boolean;
  folds: ReadonlySet<string>;
  searching: boolean;
  agents: Agents;
  reordering?: string;
  onToggle: () => void;
  activity: ActivityByKey;
  onReorder?: SessionReorder;
}) {
  const { t } = useTranslation();
  const root = family.root;
  const counts = { attention: 0, running: 0, done: 0, idle: 0 };
  let hidden = 0;
  for (const { worktree, roots } of worktrees) {
    for (const node of roots) {
      if (folded && worktree.workspace.id !== reordering && node.group === "idle")
        hidden += node.count + 1;
    }
    for (const session of treeSessions(roots)) counts[session.phase]++;
  }
  const rootFolded = folded && root.id !== reordering;
  const update = useWorkspaceUpdate(root);
  const handoff = useContextMenuHandoff();
  const rename = useWorkspaceRename(root, update);
  return (
    <section
      aria-label={root.name}
      className="mt-1 flex flex-col not-first:mt-3"
      data-testid="agent-sidebar-group"
      onDragLeave={(event) => leaveWorkspaceReorder(event)}
    >
      <ContextMenuRoot>
        <ContextMenuTrigger>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: hovering during a native row drag reveals its drop targets */}
          <div
            className="flex h-7 min-w-0 items-center gap-1.5 rounded-(--radius-control) pr-1 pl-1 hover:bg-[var(--state-hover-bg)]"
            onDragOver={onReorder ? (event) => hoverWorkspaceReorder(event, root.id) : undefined}
          >
            {rename.renaming ? (
              <div className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch">
                <FoldChevron folded={rootFolded} />
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: workspaceColor(root.id, root.color) }}
                />
                <WorkspaceNameInput
                  rename={rename}
                  className="m-0 min-w-0 flex-1 border-0 bg-transparent p-0 text-app-ui-sm font-medium text-foreground outline-none"
                />
              </div>
            ) : (
              <button
                type="button"
                aria-expanded={!rootFolded}
                onClick={onToggle}
                className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <FoldChevron folded={rootFolded} />
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: workspaceColor(root.id, root.color) }}
                />
                <span className="min-w-0 truncate text-app-ui-sm font-medium text-foreground">
                  {root.name}
                </span>
                <WhereLabel workspace={root} />
                <span className="flex-1" />
                {hidden > 0 && <HiddenSessionCount count={hidden} />}
                <StateSummary counts={counts} />
              </button>
            )}
            {!rename.renaming && <NewAgentMenu workspace={root} />}
          </div>
        </ContextMenuTrigger>
        <WorkspaceMenuContent
          workspace={root}
          handoff={handoff}
          onTogglePin={() => update({ pinned: !root.pinned })}
          onRename={rename.start}
          onColor={(color) => update({ color })}
        />
      </ContextMenuRoot>
      {worktrees.map(({ worktree, roots, hosted }) => {
        const foldedHere = folded && reordering !== worktree.workspace.id;
        const visible = foldedHere ? roots.filter((node) => node.group !== "idle") : roots;
        if (foldedHere && visible.length === 0) return null;
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: restores the fold when a native row drag leaves
          <div
            key={worktree.workspace.id}
            onDragLeave={(event) => leaveWorkspaceReorder(event, undefined, worktree.workspace.id)}
            className={cn("flex flex-col", !worktree.isRoot && "ml-3")}
          >
            {!worktree.isRoot && (
              // biome-ignore lint/a11y/noStaticElementInteractions: hovering during a native row drag reveals its drop targets
              <div
                className="flex h-6 min-w-0 items-center gap-1.5 pr-1 pl-2 text-app-micro text-muted-foreground"
                onDragOver={
                  onReorder && roots.length > 1
                    ? (event) => hoverWorkspaceReorder(event, worktree.workspace.id)
                    : undefined
                }
              >
                <GitBranch aria-hidden className="size-3 shrink-0" />
                <span className="min-w-0 truncate">
                  {worktree.branch ?? worktree.workspace.name}
                </span>
                <span className="shrink-0 rounded-full border border-border px-1.5 whitespace-nowrap">
                  {t("agentView.list.worktree")}
                </span>
                <span className="flex-1" />
                <NewAgentMenu workspace={worktree.workspace} />
              </div>
            )}
            {visible.map((node) => (
              <SessionBranch
                key={node.session.key}
                node={node}
                rootWorkspaceId={worktree.workspace.id}
                agents={agents}
                activity={activity}
                folded={folds}
                searching={searching}
                onReorder={roots.length > 1 ? onReorder : undefined}
              />
            ))}
            {worktree.isRoot && roots.length === 0 && hosted === 0 && (
              <p className="py-1 pl-7 text-app-micro text-muted-foreground">
                {t("agentView.list.no_agents")}
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}

function WhereLabel({ workspace }: { workspace: WorkspaceMeta }) {
  const status = useWorkspacesStore((s) => selectWorkspaceConnectionStatus(s, workspace.id));
  const label = locationLabel(workspace.location, { prefix: true });
  if (label === null) return null;
  return (
    <span className="flex min-w-0 shrink items-center gap-1 text-app-micro text-muted-foreground">
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", connectionStatusClassName(status))}
      />
      <span className="min-w-0 truncate">{label}</span>
    </span>
  );
}

const NewAgentMenu = memo(function NewAgentMenu({ workspace }: { workspace: WorkspaceMeta }) {
  const { t } = useTranslation();
  const start = (kind: "claude" | "codex", profileId?: string) => {
    const open = kind === "claude" ? openClaudeTab : openCodexTab;
    const tab = open(workspace.id, {
      cwd: workspace.rootPath,
      ...(profileId ? { profileId } : {}),
    });
    showInAgentView(workspace.id, tab.id);
  };
  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger>
        <IconButton label={t("agentView.list.new_agent", { name: workspace.name })} size="xs">
          <Plus aria-hidden className="size-3.5" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <NewChatMenuItems
          workspaceId={workspace.id}
          agent="claude"
          onOpen={(profileId) => start("claude", profileId)}
        />
        <NewChatMenuItems
          workspaceId={workspace.id}
          agent="codex"
          onOpen={(profileId) => start("codex", profileId)}
        />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
});
