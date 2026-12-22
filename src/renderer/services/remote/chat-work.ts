import {
  type ChatPanel,
  type ChatPanelPatch,
  type ChatWorkKind,
  DEFAULT_WORK_ITEMS,
  PANEL_ENDED_WORK,
  type RpcResult,
  type ViewAgentRow,
} from "../../../../packages/remote-protocol/src";
import type { TaskInfo } from "../chat/model";
import { type AgentRow, agentsOf, jobsOf } from "../chat/panel";
import { type ChatSource, shortTaskText, viewTaskOf } from "./chat-page";

interface Timed {
  status: string;
  startedAt?: number;
  endedAt?: number;
}

export function currentWork<T extends Timed>(work: readonly T[]): T[] {
  const ended = work
    .map((item, index) => ({ item, index, at: item.endedAt ?? item.startedAt ?? 0 }))
    .filter(({ item }) => item.status !== "running")
    .sort((a, b) => b.at - a.at || b.index - a.index)
    .slice(0, PANEL_ENDED_WORK);
  const recent = new Set(ended.map(({ item }) => item));
  return work.filter((item) => item.status === "running" || recent.has(item));
}

function toolsOf({ chat }: ChatSource) {
  return chat.history ? { ...chat.history.tools, ...chat.model.tools } : chat.model.tools;
}

function agentRowOf(agent: AgentRow): ViewAgentRow {
  return {
    toolUseId: agent.toolUseId,
    description: shortTaskText(agent.description),
    status: agent.status,
    ...(agent.startedAt !== undefined ? { startedAt: agent.startedAt } : {}),
    ...(agent.endedAt !== undefined ? { endedAt: agent.endedAt } : {}),
  };
}

export function panelWorkOf(
  source: ChatSource,
): Pick<ChatPanel, "tasks" | "agents" | "tasksTotal" | "agentsTotal"> {
  const { model } = source.chat;
  const tools = toolsOf(source);
  const jobs = jobsOf(model);
  const agents = agentsOf(model);
  return {
    tasks: currentWork(jobs).map((job) => viewTaskOf(job, tools)),
    agents: currentWork(agents).map(agentRowOf),
    tasksTotal: jobs.length,
    agentsTotal: agents.length,
  };
}

export function chatWorkOf(
  source: ChatSource,
  { kind, before, limit }: { kind: ChatWorkKind; before?: number; limit?: number },
): RpcResult<"chat.work"> {
  const { model } = source.chat;
  const page = <T>(work: readonly T[]) => {
    const end = Math.min(before ?? work.length, work.length);
    const start = Math.max(0, end - (limit ?? DEFAULT_WORK_ITEMS));
    return { start, total: work.length, items: work.slice(start, end) };
  };
  if (kind === "tasks") {
    const { items, ...place } = page<TaskInfo>(jobsOf(model));
    const tools = toolsOf(source);
    return { ...place, tasks: items.map((job) => viewTaskOf(job, tools)), agents: [] };
  }
  const { items, ...place } = page(agentsOf(model));
  return { ...place, tasks: [], agents: items.map(agentRowOf) };
}

export function chatWorkItemOf(
  source: ChatSource,
  { kind, id }: { kind: ChatWorkKind; id: string },
): RpcResult<"chat.workItem"> | null {
  const { model } = source.chat;
  if (kind === "tasks") {
    const job = jobsOf(model).find((task) => task.taskId === id);
    return job ? { task: viewTaskOf(job, toolsOf(source), true) } : null;
  }
  const agent = agentsOf(model).find((row) => row.toolUseId === id);
  if (!agent) return null;
  return {
    agent: {
      ...agentRowOf(agent),
      description: agent.description,
      ...(agent.prompt ? { prompt: agent.prompt } : {}),
    },
  };
}

export function panelPatchOf(was: string, now: string): ChatPanelPatch | null {
  if (was === now) return null;
  const before = JSON.parse(was) as Record<string, unknown>;
  const after = JSON.parse(now) as Record<string, unknown>;
  const set: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(after)) {
    if (JSON.stringify(value) !== JSON.stringify(before[key])) set[key] = value;
  }
  const gone = Object.keys(before).filter((key) => !(key in after));
  return { set: set as ChatPanelPatch["set"], ...(gone.length > 0 ? { gone } : {}) };
}

const WORK_FIELDS: ReadonlySet<string> = new Set(["tasks", "agents"]);

export function onlyWorkChanged(was: string, now: string): boolean {
  const patch = panelPatchOf(was, now);
  return (
    patch !== null && !patch.gone && Object.keys(patch.set).every((key) => WORK_FIELDS.has(key))
  );
}
