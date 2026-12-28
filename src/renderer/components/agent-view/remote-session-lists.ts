import type {
  RemoteConsent,
  RemoteSession,
  RemoteSessionAgent,
  RemoteWorkspace,
} from "../../../../packages/remote-protocol/src/rpc";
import type { AgentRun } from "../../../shared/claude/activity";
import type { RoomPeer } from "../../../shared/remote/room";
import { hasWorkingAgent } from "../../services/agent-sessions/agents";
import { compareStatusTime, ROW_GROUPS } from "../../services/agent-sessions/rows";
import { leafNode, type SessionTreeNode } from "../../services/agent-sessions/session-tree";
import { remoteSessionKey } from "../../services/agent-view/layout";
import type { RemoteResults } from "../../services/agent-view/remote-results";
import {
  remoteAgentSession,
  remoteSessionTree,
} from "../../services/agent-view/remote-session-tree";
import type { ListEntry } from "../../services/agent-view/workspace-sections";
import { remoteTitle } from "../../services/remote/display-name";
import { peerServes, peerSpeaks, type SessionsList } from "../../services/remote/room";
import type { RemoteTreeNavigation } from "./remote-session-branch";

export const tabIdOf = (session: RemoteSession) => session.tabId;

export function canReorderSession(session: RemoteSession): boolean {
  return session.state !== "ended" && (session.kind !== "terminal" || session.agent !== undefined);
}

const FAILURE_SCHEMA = "0.22.0";

export function shownSessions(
  results: Pick<RemoteResults, "session">,
  peer: RoomPeer,
  sessions: readonly RemoteSession[],
): RemoteSession[] {
  return sessions.map((session) =>
    results.session(
      peer.id,
      session,
      peerSpeaks(peer, FAILURE_SCHEMA),
      peerServes(peer, "sessions.markSeen"),
    ),
  );
}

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

export interface RemoteStatusRow {
  readonly session: RemoteSession;
  readonly peer: RoomPeer;
  readonly node: SessionTreeNode;
  readonly byKey: ReadonlyMap<string, RemoteSession>;
  readonly workspaces: ReadonlyMap<string, RemoteWorkspace>;
  readonly navigation?: RemoteTreeNavigation;
}

export function statusGroups(
  remote: readonly RemoteStatusSource[],
  query: string,
  pending: (deviceId: string, consentId: string) => boolean,
) {
  const groups = ROW_GROUPS.map((group) => ({ group, rows: [] as RemoteStatusRow[] }));
  const byGroup = new Map(groups.map(({ group, rows }) => [group, rows]));
  const consents: {
    consent: RemoteConsent;
    source: RemoteStatusSource;
    workspace?: RemoteWorkspace;
  }[] = [];
  const searching = query.trim() !== "";
  for (const source of remote) {
    const { peer, list } = source;
    const workspaces = new Map(list.workspaces.map((workspace) => [workspace.id, workspace]));
    const visible = list.sessions.filter(listedByDefault);
    const { roots, byKey } = remoteSessionTree(peer.id, visible, query, list.sessions);
    for (const node of roots) {
      const session = byKey.get(node.session.key);
      if (!session) continue;
      byGroup.get(node.group)?.push({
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
  for (const { group, rows } of groups)
    rows.sort((a, b) => compareStatusTime(group, a.node.since, b.node.since));
  return { groups, consents };
}

export function remoteListEntries(
  deviceId: string,
  sessions: readonly RemoteSession[],
  query: string,
): { entries: readonly ListEntry[]; byKey: ReadonlyMap<string, RemoteSession> } {
  const keyOf = (session: RemoteSession) => remoteSessionKey({ deviceId, ...session });
  const { roots } = remoteSessionTree(deviceId, sessions.filter(listedByDefault), query, sessions);
  const branches = new Map(roots.map((node) => [node.session.key, node]));
  const entries = sessions.flatMap((session): ListEntry[] => {
    if (session.kind === "terminal" && session.state !== "ended" && !listedByDefault(session))
      return [{ node: leafNode(remoteAgentSession(deviceId, session)), shell: true }];
    const node = branches.get(keyOf(session));
    return node ? [{ node }] : [];
  });
  return { entries, byKey: new Map(sessions.map((session) => [keyOf(session), session])) };
}

export function remoteSessionBusy(session: RemoteSession | undefined): boolean {
  return (
    session !== undefined &&
    (session.waiting !== undefined || hasWorkingAgent(agentRunsOf(session.agents)))
  );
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
