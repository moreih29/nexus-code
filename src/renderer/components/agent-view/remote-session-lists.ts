import type {
  RemoteConsent,
  RemoteSession,
  RemoteSessionAgent,
  RemoteWorkspace,
} from "../../../../packages/remote-protocol/src/rpc";
import type { AgentRun } from "../../../shared/claude/activity";
import type { RoomPeer } from "../../../shared/remote/room";
import type { AgentSession } from "../../services/agent-sessions/model";
import {
  compareStatusTime,
  groupOf,
  listed,
  matchesQuery,
  ROW_GROUPS,
} from "../../services/agent-sessions/rows";
import { type SessionTreeNode, treeSessions } from "../../services/agent-sessions/session-tree";
import { remoteSessionKey } from "../../services/agent-view/layout";
import { remoteGroupOf, remoteSessionTree } from "../../services/agent-view/remote-session-tree";
import { remoteTitle } from "../../services/remote/display-name";
import type { SessionsList } from "../../services/remote/room";
import type { RemoteTreeNavigation } from "./remote-session-branch";

export const tabIdOf = (session: RemoteSession) => session.tabId;

export function canReorderSession(session: RemoteSession): boolean {
  return session.state !== "ended" && (session.kind !== "terminal" || session.agent !== undefined);
}

export { GROUP_OF } from "../../services/agent-view/remote-session-tree";

export const FAILURE_SCHEMA = "0.22.0";

export function listedByDefault(session: RemoteSession): boolean {
  if (session.state === "ended") return false;
  if (session.kind !== "terminal") return true;
  return (
    session.failed === true ||
    session.agent !== undefined ||
    session.waiting !== undefined ||
    session.state !== "idle" ||
    session.last !== undefined
  );
}

function isEndedTerminal({ kind, state }: Pick<RemoteSession, "kind" | "state">): boolean {
  return kind === "terminal" && state === "ended";
}

export function listedSessions(
  sessions: readonly RemoteSession[],
  query: string,
  inPanel: (session: RemoteSession) => boolean,
): { listed: RemoteSession[]; plain: ReadonlyMap<string, RemoteSession[]> } {
  if (query.trim())
    return { listed: sessions.filter((s) => remoteSessionMatches(s, query)), plain: new Map() };
  const listed: RemoteSession[] = [];
  const plain = new Map<string, RemoteSession[]>();
  for (const s of sessions) {
    if (isEndedTerminal(s)) continue;
    if (listedByDefault(s) || inPanel(s)) listed.push(s);
    else plain.set(s.workspaceId, [...(plain.get(s.workspaceId) ?? []), s]);
  }
  return { listed, plain };
}

export function remoteSessionMatches(session: RemoteSession, query: string): boolean {
  if (isEndedTerminal(session)) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    remoteTitle(session.title).toLowerCase().includes(q) ||
    (session.last ?? "").toLowerCase().includes(q)
  );
}

export type RemoteStatusSource = {
  peer: RoomPeer;
  list: SessionsList;
  navigation?: RemoteTreeNavigation;
};

export type StatusRow =
  | { kind: "local"; session: AgentSession }
  | {
      kind: "remote";
      session: RemoteSession;
      peer: RoomPeer;
      node: SessionTreeNode;
      byKey: ReadonlyMap<string, RemoteSession>;
      workspaces: ReadonlyMap<string, RemoteWorkspace>;
      navigation?: RemoteTreeNavigation;
    };

export function statusGroups(
  local: readonly AgentSession[],
  remote: readonly RemoteStatusSource[],
  query: string,
  pending: (deviceId: string, consentId: string) => boolean,
) {
  const groups = ROW_GROUPS.map((group) => ({ group, rows: [] as StatusRow[] }));
  const byGroup = new Map(groups.map(({ group, rows }) => [group, rows]));
  const consents: {
    consent: RemoteConsent;
    source: RemoteStatusSource;
    workspace?: RemoteWorkspace;
  }[] = [];
  const searching = query.trim() !== "";
  for (const session of local) {
    if (listed(session) && matchesQuery(session, query))
      byGroup.get(groupOf(session))?.push({ kind: "local", session });
  }
  for (const source of remote) {
    const { peer, list } = source;
    const workspaces = new Map(list.workspaces.map((workspace) => [workspace.id, workspace]));
    const visible = list.sessions.filter(listedByDefault);
    const { roots, byKey } = remoteSessionTree(peer.id, visible, query, list.sessions);
    for (const node of roots) {
      const session = byKey.get(node.session.key);
      if (!session) continue;
      byGroup.get(node.group)?.push({
        kind: "remote",
        session,
        peer,
        node,
        byKey,
        workspaces,
        navigation: source.navigation,
      });
    }
    for (const consent of list.consents ?? []) {
      if (!pending(peer.id, consent.id)) continue;
      if (
        searching &&
        !visible.some(
          (session) =>
            session.workspaceId === consent.workspaceId && remoteSessionMatches(session, query),
        )
      )
        continue;
      consents.push({ consent, source, workspace: workspaces.get(consent.workspaceId) });
    }
  }
  const since = (row: StatusRow) => (row.kind === "remote" ? row.node.since : row.session.since);
  for (const { group, rows } of groups)
    rows.sort((a, b) => compareStatusTime(group, since(a), since(b)));
  return { groups, consents };
}

export function workspaceGroups(
  list: SessionsList | null,
  {
    query,
    deviceId = "",
    opens,
    inPanel,
    worktreesIn,
    terminalsIn,
    folds,
    reordering,
  }: {
    query: string;
    deviceId?: string;
    opens: boolean;
    inPanel: (session: RemoteSession) => boolean;
    worktreesIn: ReadonlySet<string>;
    terminalsIn?: ReadonlySet<string>;
    folds?: ReadonlySet<string>;
    reordering?: ReadonlySet<string>;
  },
) {
  const searching = query.trim().length > 0;
  const sessions = list?.sessions ?? [];
  const { listed, plain } = listedSessions(sessions, "", inPanel);
  const { roots, byKey } = remoteSessionTree(
    deviceId,
    listed.filter(listedByDefault),
    query,
    sessions,
  );
  const keyOf = (session: RemoteSession) => remoteSessionKey({ deviceId, ...session });
  const branches = new Map(roots.map((node) => [node.session.key, node]));
  const workspaces = new Map(list?.workspaces.map((w) => [w.id, w]) ?? []);
  const byWorkspace = new Map<string, RemoteSession[]>(
    [...workspaces.keys()].map((id) => [id, []]),
  );
  const hosts = new Set<string>();
  for (const root of roots) {
    for (const child of treeSessions(root.children)) {
      if (
        child.workspaceId !== root.session.workspaceId &&
        workspaces.get(child.workspaceId)?.parentId
      )
        hosts.add(child.workspaceId);
    }
  }
  const shownRoots = new Set(branches.keys());
  const panelShells = new Set(listed.filter((session) => !listedByDefault(session)).map(keyOf));
  for (const session of sessions) {
    const rows = byWorkspace.get(session.workspaceId) ?? [];
    byWorkspace.set(session.workspaceId, rows);
    const key = keyOf(session);
    const showFlat =
      !byKey.has(key) && (searching ? remoteSessionMatches(session, query) : panelShells.has(key));
    if (shownRoots.delete(key) || showFlat) rows.push(session);
  }
  const groupOfRoot = (session: RemoteSession) =>
    branches.get(keyOf(session))?.group ?? remoteGroupOf(session);
  const eligible = new Set<string>();
  const worktreeCounts = new Map<string, number>();
  const hidden = new Set<string>();
  const hiddenCounts = new Map<string, number>();
  const plainShown = searching ? new Map<string, RemoteSession[]>() : new Map(plain);
  const foldedWorkspaces = new Set(
    [...byWorkspace.keys()].filter((id) => !searching && !reordering?.has(id) && folds?.has(id)),
  );
  const keepsWorktreeVisible = (s: RemoteSession) =>
    groupOfRoot(s) !== "idle" ||
    s.limitWait !== undefined ||
    s.waiting !== undefined ||
    s.agents?.some((a) => a.state === "running" || a.state === "permissionPending") ||
    inPanel(s);
  for (const [id, rows] of byWorkspace) {
    const workspace = workspaces.get(id);
    const parent =
      workspace?.parentId === undefined ? undefined : workspaces.get(workspace.parentId);
    const rootParent = parent?.parentId === undefined ? parent : undefined;
    const canStart =
      opens && !searching && workspace && (workspace.parentId === undefined || rootParent);
    const terminals = plainShown.get(id);
    const hosting = !searching && hosts.has(id);
    if (rows.length === 0 && !terminals && !canStart && !hosting) continue;
    eligible.add(id);
    if (rootParent && !searching) eligible.add(rootParent.id);

    const parentFolded =
      rootParent && !searching && !reordering?.has(id) && folds?.has(rootParent.id);
    const ownFolded = foldedWorkspaces.has(id);
    if (parentFolded || ownFolded) {
      const visible = rows.filter((session) => groupOfRoot(session) !== "idle");
      byWorkspace.set(id, visible);
      plainShown.delete(id);
      const owner = parentFolded ? rootParent.id : id;
      const disclosedTerminals = terminalsIn?.has(id) ? (terminals?.length ?? 0) : 0;
      const count = rows.reduce(
        (total, row) =>
          groupOfRoot(row) === "idle" ? total + 1 + (branches.get(keyOf(row))?.count ?? 0) : total,
        disclosedTerminals,
      );
      hiddenCounts.set(owner, (hiddenCounts.get(owner) ?? 0) + count);
      if (parentFolded && visible.length === 0) hidden.add(id);
    }

    if (searching || !rootParent || parentFolded || reordering?.has(id)) continue;
    if (rows.some(keepsWorktreeVisible) || terminals?.some(keepsWorktreeVisible)) continue;
    worktreeCounts.set(rootParent.id, (worktreeCounts.get(rootParent.id) ?? 0) + 1);
    if (!worktreesIn.has(rootParent.id)) hidden.add(id);
  }

  const groups = [...byWorkspace].filter(([id]) => eligible.has(id) && !hidden.has(id));
  return {
    groups,
    workspaces,
    branches,
    byKey,
    plain: plainShown,
    worktreeCounts,
    foldedWorkspaces,
    hiddenCounts,
  };
}

export function agentRunsOf(agents: readonly RemoteSessionAgent[] | undefined): AgentRun[] {
  return (agents ?? []).map((agent) => ({
    id: agent.id,
    kind: agent.kind,
    ...(agent.program ? { program: agent.program } : {}),
    ...(agent.type ? { type: agent.type } : {}),
    ...(agent.description ? { description: agent.description } : {}),
    state: agent.state,
    start: agent.start,
    tools: [],
    toolCount: 0,
    failedCount: 0,
  }));
}
