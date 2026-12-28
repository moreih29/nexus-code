import {
  MAX_AGENT_DESCRIPTION,
  MAX_SESSION_AGENTS,
  MAX_SESSION_OPENER_NAME,
  type RemoteSession,
  type RemoteSessionAgent,
  type RemoteWorkspace,
  RpcErrorCode,
  type RpcParams,
  type RpcRequest,
  type RpcResult,
  type SessionState,
  UNSTARTED_TERMINALS_SCHEMA,
} from "../../../../../packages/remote-protocol/src";
import type { AgentRun } from "../../../../shared/claude/activity";
import type { CliChatState, CliSessionTab } from "../../../../shared/cli/ui";
import { speaks } from "../../../../shared/remote/room";
import { describeTerminal, isAgentSession } from "../../../../shared/sessions/agent-state";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { compareWorkspaceOrder } from "../../../../shared/workspace-order";
import type { CliServices } from "../../cli/context";
import { type ConsentControls, remoteConsents } from "../consents";
import type { RemoteNotes } from "../notes";
import { RpcFailure } from "../room";
import { fitSessionReply } from "../session-list-size";
import { oneLine, unavailable, workspaceOf } from "./common";
import { RENDERER_READ_MAX_MS, ReadBudget } from "./read-budget";
import { liveReceipts, readRenderer, receiptCovers } from "./sessions-read";
import { remoteWorkspace } from "./workspaces";

const CHAT_STATES: Record<CliChatState, SessionState> = {
  working: "running",
  asking: "needs-you",
  idle: "idle",
  error: "idle",
};

function terminalSessionState(state: string): SessionState {
  if (state === "needsInput" || state === "permissionPending") return "needs-you";
  if (state === "running" || state === "busy") return "running";
  if (state === "completed") return "new-result";
  return "idle";
}

function ordered(workspaces: readonly WorkspaceMeta[]): WorkspaceMeta[] {
  const roots = workspaces.filter((w) => !w.task).sort(compareWorkspaceOrder);
  const out: WorkspaceMeta[] = [];
  for (const root of roots)
    out.push(root, ...workspaces.filter((w) => w.task?.parentId === root.id));
  for (const w of workspaces) if (!out.includes(w)) out.push(w);
  return out;
}

export function sessionAgents(agents: readonly AgentRun[]): RemoteSessionAgent[] | undefined {
  const live = agents.filter((agent) => agent.end === undefined).slice(0, MAX_SESSION_AGENTS);
  if (live.length === 0) return undefined;
  return live.map((agent) => {
    const said = agent.description ?? (agent.kind === "print" ? agent.prompt : undefined);
    const description = said ? oneLine(said, MAX_AGENT_DESCRIPTION) : "";
    return {
      id: agent.id,
      kind: agent.kind,
      ...(agent.program ? { program: agent.program } : {}),
      ...(agent.type ? { type: oneLine(agent.type, 60) } : {}),
      ...(description ? { description } : {}),
      state: agent.state,
      start: agent.start,
    };
  });
}

function agentsField(
  services: CliServices,
  workspaceId: string,
  tabId: string,
): { agents?: RemoteSessionAgent[] } {
  const agents = sessionAgents(services.claudeAgents.list(workspaceId, tabId));
  return agents ? { agents } : {};
}

function clipOpenerName(name: string): string {
  return name.slice(0, MAX_SESSION_OPENER_NAME).replace(/[\uD800-\uDBFF]$/u, "");
}

function openerField(opener: CliSessionTab["openedBy"]): Pick<RemoteSession, "openedBy"> {
  if (!opener?.workspaceId || !opener.tabId || opener.kind === "manager") return {};
  const { workspaceId, tabId, kind, agent, name, device } = opener;
  return {
    openedBy: {
      workspaceId,
      tabId,
      kind,
      ...(agent === undefined ? {} : { agent }),
      ...(name === undefined ? {} : { name: clipOpenerName(name) }),
      ...(device ? { device: { id: device.id, name: clipOpenerName(device.name) } } : {}),
    },
  };
}

function chatSession(
  services: CliServices,
  workspaceId: string,
  tab: CliSessionTab,
): RemoteSession | undefined {
  if (tab.type !== "claude" && tab.type !== "codex") return undefined;
  const info = tab.chat;
  if (!info) return undefined;
  return {
    workspaceId,
    tabId: tab.id,
    kind: tab.type,
    title: tab.title,
    state: CHAT_STATES[info.state],
    ...(info.state === "error" ? { failed: true } : {}),
    ...(info.since !== undefined ? { since: info.since } : {}),
    ...(info.message !== undefined ? { last: oneLine(info.message) } : {}),
    ...(info.profile ? { profile: info.profile } : {}),
    ...(info.cwd ? { cwd: info.cwd } : {}),
    ...(info.state === "asking" && info.waiting
      ? {
          waiting: {
            kind: info.waiting.kind,
            text: oneLine(info.waiting.text),
            ...(info.waitingId ? { requestId: info.waitingId } : {}),
          },
        }
      : {}),
    ...(info.goal ? { goal: info.goal } : {}),
    ...(info.limitResume?.state === "waiting" && info.limitResume.at !== undefined
      ? { limitWait: { at: info.limitResume.at } }
      : {}),
    ...agentsField(services, workspaceId, tab.id),
    ...openerField(tab.openedBy),
  };
}

function terminalSession(
  services: CliServices,
  workspaceId: string,
  tab: CliSessionTab,
  now: number,
): RemoteSession {
  const claude = services.claudeStatus(workspaceId, tab.id);
  const state = describeTerminal(claude, services.activity(workspaceId, tab.id), tab.title, now);
  const agent = isAgentSession(state) ? (state.agent ?? "agent") : undefined;
  const status = agent ? (tab.dead ? "ended" : terminalSessionState(state.state)) : "idle";
  const ask = tab.dead ? undefined : terminalAsk(services, workspaceId, tab.id, claude?.status);
  return {
    workspaceId,
    tabId: tab.id,
    kind: "terminal",
    title: tab.title,
    state: status,
    ...(state.state === "error" ? { failed: true } : {}),
    ...(agent ? { agent } : {}),
    ...(state.since !== undefined ? { since: state.since } : {}),
    ...(state.message ? { last: oneLine(state.message) } : {}),
    ...(ask
      ? {
          waiting: {
            kind: "permission",
            text: oneLine(ask.target ? `${ask.tool} ${ask.target}` : ask.tool),
            requestId: ask.id,
            always: ask.always.length > 0,
            subagent: ask.agentId !== undefined,
          },
        }
      : {}),
    ...(tab.unstarted && !tab.dead ? { unstarted: true } : {}),
    ...(tab.dead ? {} : agentsField(services, workspaceId, tab.id)),
    ...openerField(tab.openedBy),
  };
}

function terminalAsk(
  services: CliServices,
  workspaceId: string,
  tabId: string,
  status: string | undefined,
) {
  return status === "permissionPending" ? services.claudeAsks(workspaceId, tabId)[0] : undefined;
}

export async function listSessions(
  services: CliServices,
  git?: WorkspaceGit,
): Promise<RpcResult<"sessions.list">> {
  return (await snapshotSessions(services, git)).list;
}

export async function serveSessionsList(
  services: CliServices,
  git: WorkspaceGit | undefined,
  notes: RemoteNotes | undefined,
  from: string,
  controls: ConsentControls,
  id: RpcRequest["id"] = 0,
  schema?: string,
): Promise<RpcResult<"sessions.list">> {
  const snapshot = await snapshotSessions(services, git, notes, "sessions.list", from);
  const list = await snapshot.forDevice(controls, schema);
  return fitSessionReply(list, id)?.list ?? list;
}

export async function reorderSessions(
  services: CliServices,
  params: RpcParams<"sessions.reorder">,
): Promise<RpcResult<"sessions.reorder">> {
  const notFound = () => new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
  if (!workspaceOf(services, params.workspaceId)) throw notFound();
  const { found } = await services.ui("agentView.reorderSessions", params).catch(unavailable);
  if (!found) throw notFound();
  return {};
}

export async function snapshotSessions(
  services: CliServices,
  git: WorkspaceGit | undefined,
  notes?: RemoteNotes,
  method: "sessions.list" | "sessions.watch" = "sessions.watch",
  from?: string,
  includeWaitingIds = false,
) {
  const budget = new ReadBudget(services, method, from, RENDERER_READ_MAX_MS);
  const workspaces = ordered(services.listWorkspaces());
  const listed = workspaces.map((w) => remoteWorkspace(w, w.task ? git?.(w) : undefined));
  const now = Date.now();
  const read = await readRenderer(
    services,
    budget,
    workspaces.map(({ id }) => id),
  );

  const incompleteWorkspaces = new Set<string>();
  const tabsByWorkspace = new Map<string, readonly CliSessionTab[]>();
  const sessions: (RemoteSession | undefined)[] = [];
  const chats: { index: number; workspaceId: string; tab: CliSessionTab }[] = [];
  for (const [index, { id: workspaceId }] of workspaces.entries()) {
    const tabs = read.tabs[index];
    if (!tabs) {
      incompleteWorkspaces.add(workspaceId);
      continue;
    }
    tabsByWorkspace.set(workspaceId, tabs);
    for (const tab of tabs) {
      if (tab.type === "claude" || tab.type === "codex") {
        chats.push({ index: sessions.length, workspaceId, tab });
        sessions.push(undefined);
      } else if (tab.type === "terminal") {
        sessions.push(terminalSession(services, workspaceId, tab, now));
      }
    }
  }
  for (const { index, workspaceId, tab } of chats) {
    sessions[index] = chatSession(services, workspaceId, tab);
  }
  for (const { index, workspaceId } of chats) {
    if (!sessions[index]) incompleteWorkspaces.add(workspaceId);
  }
  const rows = sessions.filter((row) => row !== undefined);
  const tabIds = new Set(rows.map(({ tabId }) => tabId));
  const unread = read.unread;
  const taken = services.sessionsRevision && liveReceipts(services.sessionsRevision);
  const recording = notes?.recording();
  const list: RpcResult<"sessions.list"> = {
    workspaces: listed,
    sessions: rows.map((row) => {
      const opener = row.openedBy;
      if (opener?.name !== undefined && !opener.device && tabIds.has(opener.tabId)) {
        const { name: _name, ...reference } = opener;
        row = { ...row, openedBy: reference };
      }
      if (!unread || (row.state !== "idle" && row.state !== "new-result")) return row;
      const since = unread[row.workspaceId]?.[row.tabId];
      if (
        !row.failed &&
        !row.limitWait &&
        !row.waiting &&
        since !== undefined &&
        Number.isFinite(since) &&
        !receiptCovers(taken, row.workspaceId, row.tabId, since, read.unreadAt)
      )
        return { ...row, state: "new-result", since };
      return row.state === "new-result" ? { ...row, state: "idle" } : row;
    }),
    ...(incompleteWorkspaces.size > 0 ? { incompleteWorkspaces: [...incompleteWorkspaces] } : {}),
    ...(recording ? { recording } : {}),
  };
  const waitingRequests = includeWaitingIds
    ? sessions.flatMap((row) => {
        if (!row?.waiting) return [];
        const { workspaceId, tabId, kind } = row;
        const id = row.waiting.requestId;
        if (!id) return [];
        if (
          kind === "terminal" &&
          terminalAsk(
            services,
            workspaceId,
            tabId,
            services.claudeStatus(workspaceId, tabId)?.status,
          )?.id !== id
        )
          return [];
        return [{ workspaceId, key: JSON.stringify([workspaceId, tabId, kind, id]) }];
      })
    : [];
  budget.report();
  return {
    list,
    incompleteWorkspaces,
    waitingRequests,
    async forDevice(
      controls: ConsentControls,
      schema: string | undefined,
    ): Promise<RpcResult<"sessions.list">> {
      const consentResolutions = services.consents.listResolutions();
      const consents = await remoteConsents(
        services,
        controls,
        Date.now(),
        async (id) => tabsByWorkspace.get(id) ?? [],
      );
      const startable = controls.terminal && speaks(schema, UNSTARTED_TERMINALS_SCHEMA);
      return {
        ...list,
        ...(startable ? {} : { sessions: list.sessions.filter((row) => !row.unstarted) }),
        consents,
        ...(consentResolutions.length > 0 ? { consentResolutions } : {}),
      };
    },
  };
}

export type WorkspaceGit = (workspace: WorkspaceMeta) => RemoteWorkspace["git"] | undefined;
