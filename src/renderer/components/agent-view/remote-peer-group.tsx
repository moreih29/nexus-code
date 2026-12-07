import { Monitor } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RemoteSession } from "../../../../packages/remote-protocol/src/rpc";
import type { RoomPeer } from "../../../shared/remote/room";
import { boundedPeerFoldKey } from "../../../shared/types/agent-view";
import { shortId } from "../../../shared/util/short-id";
import { leafHolding, remoteSessionKey } from "../../services/agent-view/layout";
import { reorderSubset } from "../../services/agent-view/order";
import type { RemoteResults } from "../../services/agent-view/remote-results";
import { remoteGroupOf } from "../../services/agent-view/remote-session-tree";
import { moveSessionRoot } from "../../services/agent-view/sidebar-tree";
import { remoteDisplayName } from "../../services/remote/display-name";
import { type PeerSessions, peerServes, peerSpeaks } from "../../services/remote/room";
import { useAgentViewStore } from "../../state/stores/agent-view";
import { cn } from "../../utils/cn";
import { AgentRows } from "../agent-list/agent-rows";
import { StateGlyph } from "../agent-list/session-status";
import { FoldChevron } from "../agent-list/session-tree-rows";
import { GROUP_STATE, GROUP_TINT } from "../agent-list/state-look";
import { PromptDialog, type PromptRequest } from "../ui/prompt-dialog";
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
  tabIdOf,
  workspaceGroups,
} from "./remote-session-lists";
import { OpenRemoteSessionRow, SessionMenu } from "./remote-session-row";
import { HungTerminals, WorkspaceHeading } from "./remote-workspace-heading";
import {
  hoverWorkspaceReorder,
  leaveWorkspaceReorder,
  type SessionReorder,
  useSessionReordering,
} from "./session-drop";

const ORDER_CONFIRM_MS = 18_000;

function toggleWorkspace(current: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(current);
  if (!next.delete(id)) next.add(id);
  return next;
}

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
  const workspaceFoldKey = (id: string) => boundedPeerFoldKey(`peer-ws:${peer.id}:${id}`);
  const reorderingRow = useSessionReordering(peer.id);
  const searching = query.trim() !== "";
  const [terminalsIn, setTerminalsIn] = useState<ReadonlySet<string>>(() => new Set());
  const [worktreesIn, setWorktreesIn] = useState<ReadonlySet<string>>(() => new Set());
  const [renaming, setRenaming] = useState<PeerSessionRef | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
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
  const root = useAgentViewStore((s) => s.root);
  const opens = peerServes(peer, "chat.control") || peerServes(peer, "terminal.control");
  const canReorder = !searching && peerServes(peer, "sessions.reorder");
  const ids = new Set([
    ...(list?.workspaces ?? []).map((workspace) => workspace.id),
    ...(list?.sessions ?? []).map((session) => session.workspaceId),
  ]);
  const workspaceFolds = new Set([...ids].filter((id) => folds.has(workspaceFoldKey(id))));
  const reordering = reorderingRow ? new Set([reorderingRow.workspaceId]) : undefined;
  const {
    groups,
    workspaces,
    branches,
    byKey,
    plain,
    worktreeCounts,
    foldedWorkspaces,
    hiddenCounts,
  } = workspaceGroups(list, {
    query,
    deviceId: peer.id,
    opens,
    inPanel: (s) => leafHolding(root, remoteSessionKey({ deviceId: peer.id, ...s })) !== null,
    worktreesIn,
    terminalsIn,
    folds: workspaceFolds,
    reordering,
  });
  const consents = usePeerConsents(peer.id, list?.consents);
  const counts = [
    [
      "attention",
      (list?.sessions.filter((s) => remoteGroupOf(s) === "attention").length ?? 0) +
        consents.length,
    ],
    ["running", list?.sessions.filter((s) => s.state === "running").length ?? 0],
  ] as const;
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

  const isDraggableRoot = (session: RemoteSession) =>
    canReorderSession(session) && branches.has(remoteSessionKey({ deviceId: peer.id, ...session }));
  const reorderIn =
    (workspaceId: string, rows: readonly RemoteSession[]): SessionReorder =>
    (moved, target, edge) => {
      const keys = rows.filter(canReorderSession).map(tabIdOf);
      const roots = rows.filter(isDraggableRoot).map(tabIdOf);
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
  const headed = new Set(groups.map(([id]) => id));
  const renameRequest = useMemo<PromptRequest | null>(
    () =>
      renaming && {
        title: t("tabBar.rename_tab"),
        defaultValue: renaming.title,
        confirmLabel: t("action.save"),
      },
    [renaming, t],
  );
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
          <SessionMenu onRename={() => setRenaming(ref)} onClose={() => void closePeerSession(ref)}>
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
            <span className="ml-auto flex shrink-0 items-center gap-2 text-app-micro whitespace-nowrap tabular-nums">
              {counts.map(
                ([group, count]) =>
                  count > 0 && (
                    <span
                      key={group}
                      className={cn("inline-flex items-center gap-0.5", GROUP_TINT[group])}
                      title={t(`agentList.group.${group}`)}
                      data-testid={`remote-peer-count-${group}`}
                    >
                      <StateGlyph state={GROUP_STATE[group]} still />
                      <span className="sr-only">{t(`agentList.group.${group}`)} </span>
                      {count}
                    </span>
                  ),
              )}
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
              {groups.length === 0 ? (
                <p className="px-2 py-1 text-app-micro text-muted-foreground">
                  {t("agentView.remote.empty")}
                </p>
              ) : (
                groups.map(([workspaceId, rows]) => {
                  const pending = pendingOrders.get(workspaceId);
                  const ordered = pending ? reorderSubset(rows, pending, tabIdOf) : rows;
                  const orderRows =
                    rawList?.sessions.filter((session) => session.workspaceId === workspaceId) ??
                    rows;
                  const reorder =
                    canReorder && !pending && orderRows.filter(isDraggableRoot).length > 1
                      ? reorderIn(workspaceId, orderRows)
                      : undefined;
                  const terminals = plain.get(workspaceId) ?? [];
                  const unfolded = terminalsIn.has(workspaceId);
                  const workspace = workspaces.get(workspaceId);
                  const worktreeCount = worktreeCounts.get(workspaceId);
                  const parent = workspace?.parentId;
                  const hung = parent !== undefined && workspaces.has(parent) && headed.has(parent);
                  const workspaceFolded = foldedWorkspaces.has(workspaceId);
                  const parentFolded = parent !== undefined && foldedWorkspaces.has(parent);
                  return (
                    // biome-ignore lint/a11y/noStaticElementInteractions: restores the fold when a native row drag leaves
                    <div
                      key={workspaceId}
                      onDragLeave={(event) => leaveWorkspaceReorder(event, peer.id, workspaceId)}
                      className={cn(
                        "flex flex-col not-first:mt-1.5",
                        hung && "ml-3.5 border-border border-l",
                      )}
                      data-task={hung ? "" : undefined}
                    >
                      <WorkspaceHeading
                        name={names.get(workspaceId) ?? workspaceId}
                        workspace={workspace}
                        onDragOver={
                          reorder
                            ? (event) => hoverWorkspaceReorder(event, workspaceId, peer.id)
                            : undefined
                        }
                        fold={
                          parentFolded
                            ? undefined
                            : {
                                folded: workspaceFolded,
                                hidden: hiddenCounts.get(workspaceId) ?? 0,
                                toggle: () =>
                                  useAgentViewStore
                                    .getState()
                                    .toggleFolded(workspaceFoldKey(workspaceId)),
                              }
                        }
                        worktrees={
                          workspaceFolded || worktreeCount === undefined
                            ? undefined
                            : {
                                count: worktreeCount,
                                open: worktreesIn.has(workspaceId),
                                toggle: () =>
                                  setWorktreesIn((now) => toggleWorkspace(now, workspaceId)),
                              }
                        }
                        terminals={
                          terminals.length > 0
                            ? {
                                count: terminals.length,
                                open: unfolded,
                                toggle: () =>
                                  setTerminalsIn((now) => toggleWorkspace(now, workspaceId)),
                              }
                            : undefined
                        }
                        menu={
                          opens && workspace ? (
                            <RemoteNewMenu peer={peer} workspace={workspace} />
                          ) : undefined
                        }
                      />
                      {unfolded && terminals.length > 0 && (
                        <HungTerminals
                          rows={terminals.map((session) => ({
                            key: session.tabId,
                            row: rowOf(workspaceId, session),
                          }))}
                        />
                      )}
                      {ordered.map((session) => {
                        const key = remoteSessionKey({ deviceId: peer.id, ...session });
                        const node = branches.get(key);
                        return node ? (
                          <RemoteSessionBranch
                            key={key}
                            root={node}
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
                                  branch.depth === 0 && canReorderSession(row)
                                    ? reorder
                                    : undefined,
                                  tree,
                                )
                              );
                            }}
                          />
                        ) : (
                          rowOf(workspaceId, session)
                        );
                      })}
                    </div>
                  );
                })
              )}
            </>
          )}
        </div>
      )}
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
