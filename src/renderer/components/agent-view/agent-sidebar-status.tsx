import { useMemo } from "react";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
import type { LocalInboxItem } from "@/services/agent-sessions/inbox";
import { compareStatusTime } from "@/services/agent-sessions/rows";
import {
  type SessionTreeNode,
  searchSessionTree,
  sessionTree,
  treeSessions,
} from "@/services/agent-sessions/session-tree";
import { markRead } from "@/services/agent-sessions/use-inbox";
import { orderSessions, reorderSubset } from "@/services/agent-view/order";
import type { RemoteResults } from "@/services/agent-view/remote-results";
import { moveSessionRoot, statusTrees } from "@/services/agent-view/sidebar-tree";
import { remoteDisplayName } from "@/services/remote/display-name";
import { peerServes } from "@/services/remote/room";
import { useAgentViewStore } from "@/state/stores/agent-view";
import { shortId } from "../../../shared/util/short-id";
import { AgentRows } from "../agent-list/agent-rows";
import { StatusSections } from "../agent-list/status-view";
import { type GroupsProps, NoMatch, NoWorkspaces } from "./agent-sidebar-empty";
import { SessionBranch } from "./agent-sidebar-item";
import { ConsentPages, PeerConsentCard, useConsentIsPending } from "./remote-consents";
import { RemoteSessionBranch } from "./remote-session-branch";
import {
  agentRunsOf,
  listedByDefault,
  type RemoteStatusRow,
  type RemoteStatusSource,
  statusGroups,
} from "./remote-session-lists";
import { OpenRemoteSessionRow } from "./remote-session-row";
import type { SessionReorder } from "./session-drop";

export function StatusGroups({
  agents,
  activity,
  query,
  remote,
  results,
}: GroupsProps & { remote: readonly RemoteStatusSource[]; results: RemoteResults }) {
  const folded = useAgentViewStore((s) => s.folded);
  const order = useAgentViewStore((s) => s.order);
  const pending = useConsentIsPending();
  const tree = useMemo(
    () => sessionTree([...agents.byKey.values()].map((entry) => entry.session)),
    [agents],
  );
  const searching = query.trim() !== "";
  const local = useMemo(() => statusTrees(searchSessionTree(tree, query)), [tree, query]);
  const { groups: remoteGroups, consents } = statusGroups(remote, query, pending);
  const groups = remoteGroups.map(({ group, rows: remoteRows }) => {
    const key = `status:${group}`;
    const rows: (LocalStatusTree | RemoteStatusTree)[] = [
      ...local[group].map(
        (node): LocalStatusTree => ({ kind: "local", node, key: node.session.key }),
      ),
      ...remoteRows.map((row): RemoteStatusTree => ({ kind: "remote", ...row })),
    ];
    const since = (row: (typeof rows)[number]) => row.node.since;
    rows.sort((a, b) => compareStatusTime(group, since(a), since(b)));
    const localRows = rows.filter((row) => row.kind === "local");
    const ordered = orderSessions(localRows, order[key]);
    return {
      group,
      key,
      rows:
        ordered === localRows
          ? rows
          : reorderSubset(
              rows,
              ordered.map((row) => row.key),
              (row) => row.node.session.key,
            ),
    };
  });
  const { reorder } = useStableHandlers<{ reorder: SessionReorder }>({
    reorder(moved, target, edge) {
      const group = groups.find(({ rows }) =>
        rows.some((row) => row.kind === "local" && row.key === target),
      );
      if (!group) return;
      const keys = group.rows.filter((row) => row.kind === "local").map((row) => row.key);
      useAgentViewStore
        .getState()
        .setOrder(group.key, moveSessionRoot(keys, keys, moved, target, edge));
    },
  });
  if (
    agents.families.length === 0 &&
    tree.length === 0 &&
    consents.length === 0 &&
    !remote.some(({ list }) => list.sessions.some(listedByDefault))
  )
    return <NoWorkspaces />;
  if (searching && !consents.length && groups.every(({ rows }) => rows.length === 0))
    return <NoMatch />;
  return (
    <StatusSections
      searching={searching}
      className="flex flex-col gap-1"
      sectionClassName="flex flex-col"
      testId="agent-sidebar-status"
      sectionTestId="agent-sidebar-group"
      testPrefix="agent-sidebar"
      sections={groups.map(({ group, key, rows }) => {
        const cards = group === "attention" ? consents : [];
        return {
          group,
          count: rows.length + cards.length,
          folded: !searching && folded.has(key),
          onToggle: () => useAgentViewStore.getState().toggleFolded(key),
          onMarkRead:
            group === "done"
              ? () => {
                  const local: LocalInboxItem[] = [];
                  const remote: Parameters<RemoteResults["markSeen"]>[0][number][] = [];
                  for (const row of rows) {
                    if (row.kind === "remote") {
                      for (const member of treeSessions([row.node])) {
                        const session = row.byKey.get(member.key);
                        if (session)
                          remote.push({
                            deviceId: row.peer.id,
                            session,
                            hostReceipts: peerServes(row.peer, "sessions.markSeen"),
                          });
                      }
                    } else {
                      for (const session of treeSessions([row.node])) {
                        const entry = agents.byKey.get(session.key);
                        if (entry) local.push({ workspace: entry.workspace, session });
                      }
                    }
                  }
                  markRead(local);
                  results.markSeen(remote);
                }
              : undefined,
          body: () => (
            <>
              {cards.length > 0 && (
                <div className="flex flex-col px-1 py-1" data-testid="remote-consents">
                  <ConsentPages place="agent-sidebar">
                    {cards.map(({ consent, source: { peer, list }, workspace }) => (
                      <PeerConsentCard
                        key={JSON.stringify([peer.id, consent.id])}
                        consent={consent}
                        deviceId={peer.id}
                        device={remoteDisplayName(peer.name)}
                        workspaceName={workspace?.name ?? shortId(consent.workspaceId)}
                        sessions={list.sessions}
                        showDevice
                      />
                    ))}
                  </ConsentPages>
                </div>
              )}
              {rows.map((row) =>
                row.kind === "local" ? (
                  <SessionBranch
                    key={row.key}
                    node={row.node}
                    rootWorkspaceId={row.node.session.workspaceId}
                    agents={agents}
                    activity={activity}
                    folded={folded}
                    searching={searching}
                    group={group}
                    dragScope={key}
                    onReorder={!searching && local[group].length > 1 ? reorder : undefined}
                  />
                ) : (
                  <RemoteSessionBranch
                    key={row.node.session.key}
                    root={row.node}
                    folded={folded}
                    searching={searching}
                    groupIdle
                    navigation={row.navigation}
                    workspaceOf={(id) => row.workspaces.get(id)}
                    renderRow={(node, tree) => {
                      const session = row.byKey.get(node.session.key);
                      if (!session) return null;
                      return (
                        <>
                          <OpenRemoteSessionRow
                            session={session}
                            peer={row.peer}
                            workspace={row.workspaces.get(session.workspaceId)}
                            resultFeed={results}
                            showContext
                            tree={tree}
                          />
                          <AgentRows
                            agents={agentRunsOf(session.agents)}
                            selectedId={undefined}
                            className="pl-4"
                          />
                        </>
                      );
                    }}
                  />
                ),
              )}
            </>
          ),
        };
      })}
    />
  );
}

type LocalStatusTree = { kind: "local"; key: string; node: SessionTreeNode };
type RemoteStatusTree = { kind: "remote" } & RemoteStatusRow;
