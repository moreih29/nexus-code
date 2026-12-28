import { Plus } from "lucide-react";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
import { agentsOf, hasWorkingAgent } from "@/services/agent-sessions/agents";
import type { AgentSession } from "@/services/agent-sessions/model";
import { searchSessionTree, sessionTree } from "@/services/agent-sessions/session-tree";
import { useGitFacts } from "@/services/agent-sessions/use-family";
import { workspaceColor } from "@/services/agent-view/agents";
import { parseSessionKey } from "@/services/agent-view/layout";
import { orderSessions } from "@/services/agent-view/order";
import { showInAgentView } from "@/services/agent-view/show";
import { localListEntries, moveSessionRoot } from "@/services/agent-view/sidebar-tree";
import { openTerminal } from "@/services/terminal/open-terminal";
import { openClaudeTab, openCodexTab } from "@/state/operations/tabs";
import { useAgentViewStore } from "@/state/stores/agent-view";
import { selectWorkspaceConnectionStatus, useWorkspacesStore } from "@/state/stores/workspaces";
import { cn } from "@/utils/cn";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import { locationLabel, type WorkspaceMeta } from "../../../shared/types/workspace";
import { NewChatMenuItems } from "../agent-profiles/new-chat-menu";
import { NewTerminalMenuItems } from "../agent-profiles/new-terminal-menu";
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
import type { SessionReorder } from "./session-drop";
import {
  WorkspaceHeading,
  type WorkspaceHeadingFacts,
  type WorkspaceHeadingState,
} from "./workspace-heading";
import {
  useWorkspaceSections,
  type WorkspaceFoldKey,
  WorkspaceSections,
} from "./workspace-sections";

const foldKey: WorkspaceFoldKey = (id, part) =>
  part ? `workspace:${id}:${part}` : `workspace:${id}`;

export function WorkspaceGroups({
  agents,
  activity,
  query,
  shown = true,
  remoteMatches,
}: GroupsProps & { shown?: boolean; remoteMatches: boolean }) {
  const order = useAgentViewStore((s) => s.order);
  const folded = useAgentViewStore((s) => s.folded);
  const searching = query.trim() !== "";
  const { families } = agents;
  const workspaces = useMemo(
    () => new Map(families.flatMap((f) => f.worktrees.map((w) => [w.workspace.id, w.workspace]))),
    [families],
  );
  const listed = useMemo(
    () => Array.from(workspaces.values(), ({ id, task }) => ({ id, parentId: task?.parentId })),
    [workspaces],
  );
  const tree = useMemo(
    () => sessionTree(families.flatMap((f) => f.worktrees.flatMap((w) => w.sessions))),
    [families],
  );
  const entries = useMemo(
    () => localListEntries(families, searchSessionTree(tree, query), order),
    [families, tree, query, order],
  );
  const sections = useWorkspaceSections({
    workspaces: listed,
    entries,
    query,
    canStart: true,
    busy: (key) => hasWorkingAgent(agentsOf(activity, key)),
    foldKey,
  });
  const git = useGitFacts(
    sections.filter(({ rootId }) => rootId !== undefined).map(({ id }) => id),
    shown,
  );
  const rootsIn = Map.groupBy(
    entries.filter(({ shell }) => !shell),
    ({ node }) => node.session.workspaceId,
  );
  const { reorder } = useStableHandlers<{ reorder: SessionReorder }>({
    reorder(moved, target, edge) {
      const workspaceId = parseSessionKey(target)?.workspaceId;
      if (!workspaceId) return;
      const view = useAgentViewStore.getState();
      const sessions = families
        .flatMap(({ worktrees }) => worktrees)
        .find(({ workspace }) => workspace.id === workspaceId)?.sessions;
      const keys = orderSessions(sessions ?? [], view.order[workspaceId]).map(({ key }) => key);
      const roots = (rootsIn.get(workspaceId) ?? []).map(({ node }) => node.session.key);
      view.setOrder(workspaceId, moveSessionRoot(keys, roots, moved, target, edge));
    },
  });
  if (sections.length === 0) return remoteMatches ? null : <NoMatch />;

  return (
    <WorkspaceSections
      sections={sections}
      foldKey={foldKey}
      nameOf={(id) => workspaces.get(id)?.name ?? id}
      reorderOf={({ id }) =>
        !searching && (rootsIn.get(id)?.length ?? 0) > 1 ? reorder : undefined
      }
      renderHeading={(state) => {
        const workspace = workspaces.get(state.workspaceId);
        if (!workspace) return null;
        const branch = workspace.task?.branch;
        const facts: WorkspaceHeadingFacts = {
          name: workspace.name,
          git: git.get(workspace.id) ?? (branch ? { branch } : undefined),
          where: <WhereLabel workspace={workspace} />,
          menu: <NewSessionMenu workspace={workspace} />,
        };
        return state.worktree ? (
          <WorkspaceHeading {...state} {...facts} />
        ) : (
          <RootHeading workspace={workspace} state={state} facts={facts} />
        );
      }}
      renderBranch={(node, { id }, onReorder) => (
        <SessionBranch
          key={node.session.key}
          node={node}
          rootWorkspaceId={id}
          agents={agents}
          activity={activity}
          folded={folded}
          searching={searching}
          dragScope={isShell(node.session) ? node.session.key : undefined}
          onReorder={isShell(node.session) ? undefined : onReorder}
        />
      )}
    />
  );
}

function isShell({ kind, agent, message }: AgentSession): boolean {
  return kind === "terminal" && agent === undefined && message === undefined;
}

function RootHeading({
  workspace,
  state,
  facts,
}: {
  workspace: WorkspaceMeta;
  state: WorkspaceHeadingState;
  facts: WorkspaceHeadingFacts;
}) {
  const update = useWorkspaceUpdate(workspace);
  const handoff = useContextMenuHandoff();
  const rename = useWorkspaceRename(workspace, update);
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger>
        <div>
          <WorkspaceHeading
            {...state}
            {...facts}
            color={workspaceColor(workspace.id, workspace.color)}
            nameInput={
              rename.renaming && (
                <WorkspaceNameInput
                  rename={rename}
                  className="m-0 min-w-0 flex-1 border-0 bg-transparent p-0 text-app-ui-sm font-medium text-foreground outline-none"
                />
              )
            }
          />
        </div>
      </ContextMenuTrigger>
      <WorkspaceMenuContent
        workspace={workspace}
        handoff={handoff}
        onTogglePin={() => update({ pinned: !workspace.pinned })}
        onRename={rename.start}
        onColor={(color) => update({ color })}
      />
    </ContextMenuRoot>
  );
}

function WhereLabel({ workspace }: { workspace: WorkspaceMeta }) {
  const status = useWorkspacesStore((s) => selectWorkspaceConnectionStatus(s, workspace.id));
  const label = locationLabel(workspace.location, { prefix: true });
  if (label === null || workspace.task) return null;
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

const NewSessionMenu = memo(function NewSessionMenu({ workspace }: { workspace: WorkspaceMeta }) {
  const { t } = useTranslation();
  const cwd = workspace.rootPath;
  const startChat = (agent: ChatAgent) => (profileId?: string) => {
    const open = agent === "claude" ? openClaudeTab : openCodexTab;
    const tab = open(workspace.id, { cwd, ...(profileId ? { profileId } : {}) });
    showInAgentView(workspace.id, tab.id);
  };
  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger>
        <IconButton
          label={t("agentView.list.newIn", { name: workspace.name })}
          size="xs"
          data-testid="workspace-new-menu"
        >
          <Plus aria-hidden className="size-3.5" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <NewChatMenuItems workspaceId={workspace.id} agent="claude" onOpen={startChat("claude")} />
        <NewChatMenuItems workspaceId={workspace.id} agent="codex" onOpen={startChat("codex")} />
        <NewTerminalMenuItems
          workspaceId={workspace.id}
          onOpen={(shell) => {
            const { tabId } = openTerminal({ workspaceId: workspace.id, cwd, shell });
            showInAgentView(workspace.id, tabId);
          }}
        />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
});
