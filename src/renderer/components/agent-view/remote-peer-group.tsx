import { Monitor } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RemoteSession } from "../../../../packages/remote-protocol/src/rpc";
import type { RoomPeer } from "../../../shared/remote/room";
import { boundedPeerFoldKey } from "../../../shared/types/agent-view";
import { shortId } from "../../../shared/util/short-id";
import { reorderSubset } from "../../services/agent-view/order";
import type { RemoteResults } from "../../services/agent-view/remote-results";
import { remoteGroupOf } from "../../services/agent-view/remote-session-tree";
import { moveSessionRoot } from "../../services/agent-view/sidebar-tree";
import { remoteDisplayName } from "../../services/remote/display-name";
import { type PeerSessions, peerServes, peerSpeaks } from "../../services/remote/room";
import { useAgentViewStore } from "../../state/stores/agent-view";
import { AgentRows } from "../agent-list/agent-rows";
import { SessionMenu, useSessionRename } from "../agent-list/session-menu";
import { FoldChevron, StateSummary } from "../agent-list/session-tree-rows";
import { ConsentPages, PeerConsentCard, usePeerConsents } from "./remote-consents";
import { RemoteNewMenu } from "./remote-new-menu";
import { type PeerAction, PLATFORMS, RemotePeerActions } from "./remote-peer-actions";
import { type PeerReorder, RemotePeerHeader } from "./remote-peer-header";
import {
  closePeerSession,
  type PeerSessionRef,
  renamePeerSession,
  reorderPeerSessions,
} from "./remote-session-actions";
import {
  type RemoteRowTree,
  RemoteSessionBranch,
  type RemoteTreeNavigation,
} from "./remote-session-branch";
import {
  agentRunsOf,
  canReorderSession,
  FAILURE_SCHEMA,
  remoteListEntries,
  remoteSessionBusy,
  tabIdOf,
} from "./remote-session-lists";
import { OpenRemoteSessionRow } from "./remote-session-row";
import { RemoteWorkspaceHeading } from "./remote-workspace-heading";
import type { SessionReorder } from "./session-drop";
import {
  useWorkspaceSections,
  type WorkspaceFoldKey,
  WorkspaceSections,
} from "./workspace-sections";

const ORDER_CONFIRM_MS = 18_000;

export function PeerGroup({
  peer,
  sessions,
  query,
  reorder,
  results,
  navigation,
  onPeerAction,
}: {
  peer: RoomPeer;
  sessions: PeerSessions | undefined;
  query: string;
  reorder?: PeerReorder;
  results?: RemoteResults;
  navigation?: RemoteTreeNavigation;
  onPeerAction?: (action: PeerAction) => void;
}) {
  const { t } = useTranslation();
  const folds = useAgentViewStore((s) => s.folded);
  const peerFoldKey = boundedPeerFoldKey(`peer:${peer.id}`);
  const foldKey: WorkspaceFoldKey = (id, part) =>
    boundedPeerFoldKey(`peer-ws:${peer.id}:${id}${part ? `:${part}` : ""}`);
  const searching = query.trim() !== "";
  const rename = useSessionRename(renamePeerSession);
  const [pendingOrders, setPendingOrders] = useState<ReadonlyMap<string, readonly string[]>>(
    () => new Map(),
  );
  const folded = !searching && folds.has(peerFoldKey);
  const rawList = sessions?.status === "ready" ? sessions.list : null;
  const list =
    rawList && results
      ? {
          ...rawList,
          sessions: rawList.sessions.map((session) =>
            results.session(
              peer.id,
              session,
              peerSpeaks(peer, FAILURE_SCHEMA),
              peerServes(peer, "sessions.markSeen"),
            ),
          ),
        }
      : rawList;
  const opens = peerServes(peer, "chat.control") || peerServes(peer, "terminal.control");
  const canReorder = !searching && peerServes(peer, "sessions.reorder");
  const ordered = [...pendingOrders].reduce<readonly RemoteSession[]>(
    (rows, [workspaceId, tabIds]) =>
      reorderSubset(rows, tabIds, (s) => (s.workspaceId === workspaceId ? s.tabId : "")),
    list?.sessions ?? [],
  );
  const { entries, byKey } = remoteListEntries(peer.id, ordered, query);
  const workspaces = new Map(list?.workspaces.map((w) => [w.id, w]) ?? []);
  const sections = useWorkspaceSections({
    deviceId: peer.id,
    workspaces: list?.workspaces ?? [],
    entries,
    query,
    canStart: opens,
    busy: (key) => remoteSessionBusy(byKey.get(key)),
    foldKey,
  });
  const consents = usePeerConsents(peer.id, list?.consents);
  const counts = { attention: consents.length, running: 0, done: 0, idle: 0 };
  for (const session of list?.sessions ?? []) counts[remoteGroupOf(session)]++;
  const names = new Map(list?.workspaces.map((w) => [w.id, remoteDisplayName(w.name)]) ?? []);
  useEffect(() => {
    if (!rawList) return;
    setPendingOrders((pending) => {
      if (pending.size === 0) return pending;
      const next = new Map(pending);
      for (const [workspaceId, tabIds] of pending) {
        const rows = rawList.sessions.filter((session) => session.workspaceId === workspaceId);
        if (reorderSubset(rows, tabIds, tabIdOf) === rows) next.delete(workspaceId);
      }
      return next.size === pending.size ? pending : next;
    });
  }, [rawList]);

  const movableIn = Map.groupBy(
    entries.flatMap(({ node }) => {
      const session = byKey.get(node.session.key);
      return session && canReorderSession(session) ? [session] : [];
    }),
    (session) => session.workspaceId,
  );
  const reorderIn =
    (workspaceId: string): SessionReorder =>
    (moved, target, edge) => {
      const keys = ordered
        .filter((session) => session.workspaceId === workspaceId && canReorderSession(session))
        .map(tabIdOf);
      const roots = (movableIn.get(workspaceId) ?? []).map(tabIdOf);
      const tabIds = moveSessionRoot(keys, roots, moved, target, edge).filter(
        (id, i) => id !== keys[i],
      );
      if (tabIds.length === 0) return;
      const preview = (order: readonly string[] | undefined) =>
        setPendingOrders((pending) => {
          if (order) return new Map(pending).set(workspaceId, order);
          if (pending.get(workspaceId) !== tabIds) return pending;
          const next = new Map(pending);
          next.delete(workspaceId);
          return next;
        });
      void reorderPeerSessions(peer.id, workspaceId, tabIds, preview).then((ok) => {
        if (ok) setTimeout(() => preview(undefined), ORDER_CONFIRM_MS);
      });
    };
  const rowOf = (
    workspaceId: string,
    session: RemoteSession,
    reorder?: SessionReorder,
    tree?: RemoteRowTree,
  ) => {
    const row = (
      <OpenRemoteSessionRow
        session={session}
        peer={peer}
        workspace={workspaces.get(workspaceId)}
        reorder={reorder}
        resultFeed={results}
        tree={tree}
      />
    );
    const ref: PeerSessionRef = {
      deviceId: peer.id,
      deviceName: remoteDisplayName(peer.name),
      workspaceId,
      tabId: session.tabId,
      kind: session.kind,
      title: remoteDisplayName(session.title),
    };
    const controls = peerServes(
      peer,
      session.kind === "terminal" ? "terminal.control" : "chat.control",
    );
    return (
      <Fragment key={session.tabId}>
        {controls ? (
          <SessionMenu
            onRename={() => rename.start(ref)}
            onClose={() => void closePeerSession(ref)}
          >
            {row}
          </SessionMenu>
        ) : (
          row
        )}
        <AgentRows agents={agentRunsOf(session.agents)} selectedId={undefined} className="pl-4" />
      </Fragment>
    );
  };

  return (
    <div className="flex flex-col" data-testid="remote-peer">
      <div className="flex items-center gap-0.5">
        <RemotePeerHeader
          id={peer.id}
          reorder={reorder}
          expanded={!folded}
          onToggle={() => useAgentViewStore.getState().toggleFolded(peerFoldKey)}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-(--radius-control) py-1 pr-2 pl-1 hover:bg-[var(--state-hover-bg)]"
        >
          <FoldChevron folded={folded} />
          <Monitor aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate text-app-ui-sm text-foreground">
            {remoteDisplayName(peer.name)}
          </span>
          <span className="min-w-0 truncate text-app-micro text-muted-foreground">
            {PLATFORMS.get(peer.platform) ?? remoteDisplayName(peer.platform)}
          </span>
          {folded && list && (
            <span className="ml-auto">
              <StateSummary counts={counts} testPrefix="remote-peer" />
            </span>
          )}
        </RemotePeerHeader>
        {onPeerAction && <RemotePeerActions peer={peer} onAction={onPeerAction} />}
      </div>
      {!folded && (
        <div className="flex flex-col pl-3">
          {!sessions || sessions.status === "loading" ? (
            <p className="px-2 py-1 text-app-micro text-muted-foreground">
              {t("agentView.remote.loading")}
            </p>
          ) : sessions.status === "unavailable" ? (
            <p className="px-2 py-1 text-app-micro text-muted-foreground">
              {t("agentView.remote.unavailable")}
            </p>
          ) : (
            <>
              {consents.length > 0 && (
                <div className="flex flex-col px-1 py-1" data-testid="remote-consents">
                  <ConsentPages place={JSON.stringify(["computer", peer.id])}>
                    {consents.map((consent) => (
                      <PeerConsentCard
                        key={consent.id}
                        consent={consent}
                        deviceId={peer.id}
                        device={remoteDisplayName(peer.name)}
                        sessions={sessions.list.sessions}
                        workspaceName={
                          names.get(consent.workspaceId) ?? shortId(consent.workspaceId)
                        }
                      />
                    ))}
                  </ConsentPages>
                </div>
              )}
              {sections.length === 0 ? (
                <p className="px-2 py-1 text-app-micro text-muted-foreground">
                  {t("agentView.remote.empty")}
                </p>
              ) : (
                <WorkspaceSections
                  sections={sections}
                  deviceId={peer.id}
                  foldKey={foldKey}
                  nameOf={(id) => names.get(id) ?? id}
                  reorderOf={({ id }) =>
                    canReorder && !pendingOrders.has(id) && (movableIn.get(id)?.length ?? 0) > 1
                      ? reorderIn(id)
                      : undefined
                  }
                  renderHeading={(state) => {
                    const workspace = workspaces.get(state.workspaceId);
                    return (
                      <RemoteWorkspaceHeading
                        peer={peer}
                        workspace={workspace}
                        state={state}
                        facts={{
                          name: names.get(state.workspaceId) ?? state.workspaceId,
                          git: workspace?.git,
                          menu: opens && workspace && (
                            <RemoteNewMenu peer={peer} workspace={workspace} />
                          ),
                        }}
                      />
                    );
                  }}
                  renderBranch={(root, _section, reorder) => (
                    <RemoteSessionBranch
                      key={root.session.key}
                      root={root}
                      folded={folds}
                      searching={searching}
                      navigation={navigation}
                      workspaceOf={(id) => workspaces.get(id)}
                      renderRow={(branch, tree) => {
                        const row = byKey.get(branch.session.key);
                        return (
                          row &&
                          rowOf(
                            row.workspaceId,
                            row,
                            branch.depth === 0 && canReorderSession(row) ? reorder : undefined,
                            tree,
                          )
                        );
                      }}
                    />
                  )}
                />
              )}
            </>
          )}
        </div>
      )}
      {rename.dialog}
    </div>
  );
}
