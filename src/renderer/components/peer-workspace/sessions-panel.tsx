import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RemoteSession, RemoteWorkspace } from "../../../../packages/remote-protocol/src/rpc";
import type { AgentListView } from "../../../shared/agent-list/view";
import { DEFAULT_AGENT_LIST_VIEW } from "../../../shared/agent-list/view";
import type { RoomPeer } from "../../../shared/remote/room";
import { useRemoteResults } from "../../services/agent-view/remote-results";
import { remoteDisplayName } from "../../services/remote/display-name";
import type { PeerGitFile } from "../../services/remote/peer-git-status";
import { type PeerSessions, peerServes, peerSpeaks } from "../../services/remote/room";
import { selectPeerWorkspace } from "../../state/operations/workspace-selection";
import { useAgentListViewStore } from "../../state/stores/agent-list-view";
import {
  EMPTY_PEER_VIEW,
  type PeerWorkspaceTarget,
  peerTabId,
  peerTargetId,
  usePeerWorkspaceStore,
} from "../../state/stores/peer-workspace";
import type { RemoteTarget } from "../../state/stores/remote-view";
import { AgentRows } from "../agent-list/agent-rows";
import { ViewSwitch } from "../agent-list/view-switch";
import {
  closePeerSession,
  type PeerSessionRef,
  renamePeerSession,
} from "../agent-view/remote-session-actions";
import { agentRunsOf, FAILURE_SCHEMA } from "../agent-view/remote-session-lists";
import { OpenRemoteSessionRow, SessionMenu } from "../agent-view/remote-session-row";
import { EmptyState } from "../ui/empty-state";
import { PromptDialog, type PromptRequest } from "../ui/prompt-dialog";
import { SearchInput } from "../ui/search-input";
import {
  PeerNewChat,
  PeerStatusView,
  PeerTaskView,
  type RenderSession,
} from "./peer-session-views";
import { peerTarget } from "./room";
import { showPeerWorkspaceSession } from "./session-placement";

type Listing = { workspaces: readonly RemoteWorkspace[]; sessions: readonly RemoteSession[] };

export function peerFamilyListing(
  target: PeerWorkspaceTarget,
  listing: PeerSessions | undefined,
  shownSessions: readonly RemoteSession[] | undefined,
): Listing | undefined {
  if (listing?.status === "ready") {
    const rootId = target.workspace.parentId ?? target.workspaceId;
    const workspaces = listing.list.workspaces.filter(
      (workspace) => workspace.id === rootId || workspace.parentId === rootId,
    );
    if (workspaces.some((workspace) => workspace.id === target.workspaceId)) {
      const ids = new Set(workspaces.map((workspace) => workspace.id));
      return {
        workspaces,
        sessions: listing.list.sessions.filter((session) => ids.has(session.workspaceId)),
      };
    }
  }
  return shownSessions && { workspaces: [target.workspace], sessions: shownSessions };
}

export function peerFamilyRoot(
  target: PeerWorkspaceTarget,
  family: Listing | undefined,
): RemoteWorkspace {
  const rootId = target.workspace.parentId ?? target.workspaceId;
  return family?.workspaces.find((workspace) => workspace.id === rootId) ?? target.workspace;
}

export function PeerSessionsPanel({
  target,
  peer,
  listing,
}: {
  target: PeerWorkspaceTarget;
  peer?: RoomPeer;
  listing?: PeerSessions;
}) {
  const { t } = useTranslation();
  const id = peerTargetId(target);
  const { sessions, tabs, activePath, agentListView } = usePeerWorkspaceStore(
    (s) => s.views[id] ?? EMPTY_PEER_VIEW,
  );
  const defaultView = useAgentListViewStore((s) => s.defaultView ?? DEFAULT_AGENT_LIST_VIEW);
  const view: AgentListView = agentListView ?? defaultView;
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<PeerSessionRef | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const selected = tabs.find((tab) => peerTabId(tab) === activePath);
  const activeTabId = selected?.type === "peer.session" ? selected.target.tabId : undefined;
  const device: RoomPeer = peer ?? {
    id: target.deviceId,
    name: target.deviceName,
    platform: target.platform,
    online: false,
  };
  const results = useRemoteResults(peer ? [peer] : [], true, target.accountKey);
  const family = peerFamilyListing(target, listing, sessions);
  const renameRequest = useMemo<PromptRequest | null>(
    () =>
      renaming && {
        title: t("tabBar.rename_tab"),
        defaultValue: renaming.title,
        confirmLabel: t("action.save"),
      },
    [renaming, t],
  );

  const open = (opened: RemoteTarget) => {
    if (opened.workspaceId === target.workspaceId) {
      showPeerWorkspaceSession(target, opened);
      return;
    }
    const workspace = family?.workspaces.find(({ id }) => id === opened.workspaceId);
    if (!workspace) return;
    const next = peerTarget(target.accountKey, device, workspace);
    selectPeerWorkspace(next);
    usePeerWorkspaceStore.getState().setFilesMode(peerTargetId(next), "agents");
    showPeerWorkspaceSession(next, opened);
  };

  const showChanges = (workspace: RemoteWorkspace, file?: PeerGitFile) => {
    let at = id;
    if (workspace.id !== target.workspaceId) {
      const next = peerTarget(target.accountKey, device, workspace);
      selectPeerWorkspace(next);
      at = peerTargetId(next);
    }
    const store = usePeerWorkspaceStore.getState();
    store.setFilesMode(at, "git");
    if (file) store.openDiff(at, file, file.unstaged ? "unstaged" : "staged");
  };
  const rootWorkspace = peerFamilyRoot(target, family);

  const body = (() => {
    if (!family) {
      return (
        <EmptyState
          title={
            device.online
              ? t("agentView.remote.loading")
              : t("agentView.remote.offline", { device: remoteDisplayName(device.name) })
          }
          tone="status"
        />
      );
    }
    const list = {
      workspaces: [...family.workspaces],
      sessions: family.sessions.map((session) =>
        results.session(
          device.id,
          session,
          peerSpeaks(device, FAILURE_SCHEMA),
          peerServes(device, "sessions.markSeen"),
        ),
      ),
    };
    const renderSession: RenderSession = (session, tree, compact = false) => {
      const workspace = list.workspaces.find(({ id }) => id === session.workspaceId);
      const ref: PeerSessionRef = {
        deviceId: device.id,
        deviceName: remoteDisplayName(device.name),
        workspaceId: session.workspaceId,
        tabId: session.tabId,
        kind: session.kind,
        title: remoteDisplayName(session.title),
      };
      const row = (
        <OpenRemoteSessionRow
          session={session}
          peer={device}
          workspace={workspace}
          resultFeed={results}
          compact={compact}
          tree={
            compact
              ? tree
              : {
                  ...tree,
                  elsewhere:
                    tree.elsewhere ?? (workspace?.parentId !== undefined ? workspace : undefined),
                }
          }
          className="w-full"
          aria-current={
            (session.workspaceId === target.workspaceId && session.tabId === activeTabId) ||
            undefined
          }
          onOpenSession={open}
        />
      );
      const controls = peerServes(
        device,
        session.kind === "terminal" ? "terminal.control" : "chat.control",
      );
      return (
        <>
          {controls ? (
            <SessionMenu
              onRename={() => setRenaming(ref)}
              onClose={() => void closePeerSession(ref)}
            >
              {row}
            </SessionMenu>
          ) : (
            row
          )}
          <AgentRows
            agents={agentRunsOf(session.agents)}
            selectedId={undefined}
            className={compact ? "pr-2 pb-1 pl-6" : "pl-4"}
          />
        </>
      );
    };
    return view === "task" ? (
      <PeerTaskView
        device={device}
        peer={peer}
        list={list}
        query={query}
        renderSession={renderSession}
        onOpenSession={open}
        onShowChanges={showChanges}
      />
    ) : (
      <PeerStatusView
        device={device}
        list={list}
        query={query}
        results={results}
        renderSession={renderSession}
      />
    );
  })();

  return (
    <div
      className="@container/agents flex min-h-0 flex-1 flex-col"
      data-testid="peer-agent-list-panel"
    >
      <div className="flex flex-col gap-2 border-b border-border/50 px-2 py-2">
        <SearchInput value={query} onChange={setQuery} label={t("agentList.list.search")} />
        <div className="flex items-center gap-1">
          <ViewSwitch
            view={view}
            onChange={(next) => usePeerWorkspaceStore.getState().setAgentListView(id, next)}
          />
          {peer && <PeerNewChat peer={peer} workspace={rootWorkspace} onOpenSession={open} />}
        </div>
      </div>
      <div className="app-scrollbar min-h-0 flex-1 overflow-auto">{body}</div>
      <PromptDialog
        request={renameRequest}
        busy={renameBusy}
        onCancel={() => setRenaming(null)}
        onConfirm={(title) => {
          if (!renaming) return;
          setRenameBusy(true);
          void renamePeerSession(renaming, title).then(() => {
            setRenameBusy(false);
            setRenaming(null);
          });
        }}
      />
    </div>
  );
}
