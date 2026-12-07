import {
  ChevronDown,
  Ellipsis,
  FileDiff,
  MessageSquarePlus,
  Plus,
  SquareTerminal,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { copyTextViaIpc } from "@/utils/clipboard";
import type { RemoteSession, RemoteWorkspace } from "../../../../packages/remote-protocol/src/rpc";
import { peerWorkspaceId } from "../../../shared/fs/peer-url";
import type { RoomPeer } from "../../../shared/remote/room";
import { chatAgentOf, DEFAULT_TASK_AGENT } from "../../../shared/sessions/task-agent";
import { type SessionTreeNode, treeSessions } from "../../services/agent-sessions/session-tree";
import type { RemoteResults } from "../../services/agent-view/remote-results";
import { remoteSessionTree } from "../../services/agent-view/remote-session-tree";
import { remoteDisplayName } from "../../services/remote/display-name";
import type { PeerGitFile } from "../../services/remote/peer-git-status";
import { peerServes } from "../../services/remote/room";
import { useAgentViewStore } from "../../state/stores/agent-view";
import type { RemoteTarget } from "../../state/stores/remote-view";
import { useTerminalStore } from "../../state/stores/terminal";
import { useUIStore } from "../../state/stores/ui";
import { ListNote, StatusSections } from "../agent-list/status-view";
import { TaskHeaderAction, TaskHeaderLine } from "../agent-list/task-row-line";
import { TaskSections, worktreeName } from "../agent-list/task-view";
import { RemoteNewMenu } from "../agent-view/remote-new-menu";
import {
  newPeerChat,
  newPeerTerminal,
  type PeerWorkspaceRef,
} from "../agent-view/remote-session-actions";
import { RemoteSessionBranch } from "../agent-view/remote-session-branch";
import { listedByDefault, statusGroups } from "../agent-view/remote-session-lists";
import { ClaudeIcon, CodexIcon } from "../chat/agent-icons";
import { Button } from "../ui/button";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { PeerTaskInfo } from "./task-info";

export type RenderSession = (
  session: RemoteSession,
  tree: Parameters<Parameters<typeof RemoteSessionBranch>[0]["renderRow"]>[1],
  compact?: boolean,
) => ReactNode;

export function PeerStatusView({
  device,
  list,
  query,
  results,
  renderSession,
}: {
  device: RoomPeer;
  list: { workspaces: RemoteWorkspace[]; sessions: RemoteSession[] };
  query: string;
  results: RemoteResults;
  renderSession: RenderSession;
}) {
  const { t } = useTranslation();
  const folds = useUIStore((s) => s.agentListFoldedGroups);
  const familyFolds = useAgentViewStore((s) => s.folded);
  const searching = query.trim() !== "";
  const { groups } = statusGroups([], [{ peer: device, list }], query, () => false);
  return (
    <StatusSections
      searching={searching}
      empty={<ListNote>{searching ? t("agentList.list.no_match") : t("agentList.none")}</ListNote>}
      testId="peer-agent-list-status-view"
      sections={groups.map(({ group, rows }) => {
        const remoteRows = rows.flatMap((row) => (row.kind === "remote" ? [row] : []));
        return {
          group,
          count: remoteRows.length,
          folded: !searching && folds.has(group),
          onToggle: () => useUIStore.getState().toggleAgentListGroup(group),
          onMarkRead:
            group === "done"
              ? () =>
                  results.markSeen(
                    remoteRows.flatMap((row) =>
                      [...treeSessions([row.node])].flatMap((member) => {
                        const session = row.byKey.get(member.key);
                        return session
                          ? [
                              {
                                deviceId: device.id,
                                session,
                                hostReceipts: peerServes(device, "sessions.markSeen"),
                              },
                            ]
                          : [];
                      }),
                    ),
                  )
              : undefined,
          body: () =>
            remoteRows.map((row) => (
              <RemoteSessionBranch
                key={row.node.session.key}
                root={row.node}
                folded={familyFolds}
                searching={searching}
                groupIdle
                workspaceOf={(id) => row.workspaces.get(id)}
                renderRow={(node, tree) => {
                  const session = row.byKey.get(node.session.key);
                  return session ? renderSession(session, tree) : null;
                }}
              />
            )),
        };
      })}
    />
  );
}

export function PeerTaskView({
  device,
  peer,
  list,
  query,
  renderSession,
  onOpenSession,
  onShowChanges,
}: {
  device: RoomPeer;
  peer?: RoomPeer;
  list: { workspaces: RemoteWorkspace[]; sessions: RemoteSession[] };
  query: string;
  renderSession: RenderSession;
  onOpenSession: (opened: RemoteTarget) => void;
  onShowChanges: (workspace: RemoteWorkspace, file?: PeerGitFile) => void;
}) {
  const unfolded = useUIStore((s) => s.agentListUnfoldedTasks);
  const familyFolds = useAgentViewStore((s) => s.folded);
  const needle = query.trim().toLowerCase();
  const searching = needle !== "";
  const { roots, byKey } = remoteSessionTree(
    device.id,
    list.sessions.filter(listedByDefault),
    query,
    list.sessions,
  );
  const rootsOf = new Map<string, SessionTreeNode[]>();
  for (const root of roots) {
    const at = root.session.workspaceId;
    rootsOf.set(at, [...(rootsOf.get(at) ?? []), root]);
  }
  const workspaceOf = (id: string) => list.workspaces.find((workspace) => workspace.id === id);
  const shown = list.workspaces.filter(
    (workspace) =>
      !searching ||
      rootsOf.has(workspace.id) ||
      peerWorktreeName(workspace).toLowerCase().includes(needle),
  );
  return (
    <TaskSections
      testId="peer-agent-list-task-view"
      sections={shown.map((workspace) => {
        const here = rootsOf.get(workspace.id) ?? [];
        const foldId = peerWorkspaceId(device.id, workspace.id);
        const open = unfolded.has(foldId);
        return {
          key: workspace.id,
          name: peerWorktreeName(workspace),
          header: (
            <PeerTaskHeading
              workspace={workspace}
              peer={peer}
              unfolded={open}
              onToggle={() => useUIStore.getState().toggleAgentListTask(foldId)}
              onOpenSession={onOpenSession}
              onShowChanges={() => onShowChanges(workspace)}
            />
          ),
          info: open && (
            <PeerTaskInfo
              deviceId={device.id}
              workspace={workspace}
              canRead={peerServes(peer, "git")}
              onOpenFile={(file) => onShowChanges(workspace, file)}
              onShowChanges={() => onShowChanges(workspace)}
            />
          ),
          empty: here.length === 0,
          rows: here.map((root) => (
            <RemoteSessionBranch
              key={root.session.key}
              root={root}
              folded={familyFolds}
              searching={searching}
              workspaceOf={workspaceOf}
              renderRow={(node, tree) => {
                const session = byKey.get(node.session.key);
                return session ? (
                  <div className="border-t border-border">{renderSession(session, tree, true)}</div>
                ) : null;
              }}
            />
          )),
        };
      })}
    />
  );
}

export function peerWorktreeName(workspace: RemoteWorkspace): string {
  return remoteDisplayName(
    worktreeName(workspace.name, workspace.parentId === undefined, workspace.git?.branch),
  );
}

export function PeerTaskHeading({
  workspace,
  peer,
  unfolded,
  onToggle,
  onOpenSession,
  onShowChanges,
}: {
  workspace: RemoteWorkspace;
  peer?: RoomPeer;
  unfolded: boolean;
  onToggle: () => void;
  onOpenSession: (opened: RemoteTarget) => void;
  onShowChanges: () => void;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const branch = workspace.git?.branch;
  const where: PeerWorkspaceRef | undefined = peer && {
    deviceId: peer.id,
    deviceName: peer.name,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    path: workspace.path,
  };
  return (
    <TaskHeaderLine
      name={peerWorktreeName(workspace)}
      isRoot={workspace.parentId === undefined}
      branch={branch ? remoteDisplayName(branch) : undefined}
      changed={workspace.git?.uncommitted ?? 0}
      unfolded={unfolded}
      onToggle={onToggle}
      menuOpen={menuOpen}
      testId="peer-agent-list-task-header"
      actions={
        <>
          <TaskHeaderAction label={t("agentList.detail.show_changes")} onClick={onShowChanges}>
            <FileDiff aria-hidden className="size-3.5" />
          </TaskHeaderAction>
          {where && peerServes(peer, "terminal.control") && (
            <TaskHeaderAction
              label={t("agentList.task.open_terminal")}
              onClick={() => void newPeerTerminal(where, undefined, onOpenSession)}
            >
              <SquareTerminal aria-hidden className="size-3.5" />
            </TaskHeaderAction>
          )}
          {where && peerServes(peer, "chat.control") && (
            <TaskHeaderAction
              label={t("agentList.list.new_claude")}
              onClick={() => void newPeerChat(where, "claude", undefined, onOpenSession)}
            >
              <MessageSquarePlus aria-hidden className="size-3.5" />
            </TaskHeaderAction>
          )}
          <DropdownMenuRoot onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger>
              <Button
                size="icon-sm"
                variant="ghost"
                className="size-6"
                tooltip={t("agentList.task.more")}
              >
                <Ellipsis aria-hidden className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void copyTextViaIpc(workspace.path)}>
                {t("agentList.task.copy_path")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuRoot>
        </>
      }
    />
  );
}

export function PeerNewChat({
  peer,
  workspace,
  onOpenSession,
}: {
  peer: RoomPeer;
  workspace: RemoteWorkspace;
  onOpenSession: (opened: RemoteTarget) => void;
}) {
  const { t } = useTranslation();
  const agent = chatAgentOf(useTerminalStore((s) => s.taskAgent ?? DEFAULT_TASK_AGENT));
  if (!peerServes(peer, "chat.control")) return null;
  const where: PeerWorkspaceRef = {
    deviceId: peer.id,
    deviceName: peer.name,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    path: workspace.path,
  };
  const Icon = agent === "claude" ? ClaudeIcon : CodexIcon;
  const label = t(agent === "claude" ? "tabBar.new_claude" : "tabBar.new_codex");
  return (
    <div className="ml-auto flex">
      <Button
        size="icon-sm"
        className="w-auto gap-1 rounded-r-none px-2 @max-[200px]/agents:px-1.5"
        tooltip={label}
        onClick={() => void newPeerChat(where, agent, undefined, onOpenSession)}
        data-testid="peer-agent-list-new-chat"
        data-agent={agent}
      >
        <Plus aria-hidden className="size-3.5" />
        <Icon aria-hidden className="size-3.5 @max-[200px]/agents:hidden" />
      </Button>
      <RemoteNewMenu
        peer={peer}
        workspace={workspace}
        onOpenSession={onOpenSession}
        chatsOnly
        trigger={
          <Button
            size="icon-sm"
            className="w-6 rounded-l-none border-l border-primary-foreground/25"
            tooltip={t("agentList.list.new_chat")}
          >
            <ChevronDown aria-hidden className="size-3.5" />
          </Button>
        }
      />
    </div>
  );
}
