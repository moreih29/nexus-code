import type { AgentRun } from "../../../shared/claude/activity";
import type { AssistantItem, ChatItem, ChatModel, TaskInfo, ToolCall, UserItem } from "./model";

import { num, rec, str } from "./panel-values";

export const AGENT_TOOLS = new Set(["Agent", "Task"]);

const AGENT_TASK_TYPES = new Set([
  "local_agent",
  "remote_agent",
  "in_process_teammate",
  "codex_subagent",
]);

export type AgentStatus = "running" | "completed" | "failed" | "stopped";

export interface AgentRow {
  toolUseId: string;
  taskId?: string;
  description: string;
  subagentType?: string;
  model?: string;
  status: AgentStatus;
  startedAt?: number;
  endedAt?: number;
  toolCount: number;
  currentTool?: string;
  lastText?: string;
  prompt?: string;
  teammate: boolean;
  endpoint?: string;
  run?: AgentRun;
}

function agentStatus(task: TaskInfo | undefined, tool: ToolCall | undefined): AgentStatus {
  const status = task?.status ?? tool?.status;
  switch (status) {
    case "running":
    case "streaming":
      return "running";
    case "completed":
    case "done":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    default:
      return "stopped";
  }
}

interface CallTimes {
  started: Map<string, number>;
  ended: Map<string, { at?: number; status: string }>;
}

function callTimesOf(items: readonly ChatItem[]): CallTimes {
  const started = new Map<string, number>();
  const ended = new Map<string, { at?: number; status: string }>();
  for (const item of items) {
    if (item.kind === "task_end" && item.toolUseId) {
      ended.set(item.toolUseId, { at: item.at, status: item.status });
    } else if (item.kind === "assistant" && item.at !== undefined) {
      for (const block of item.blocks) {
        if (block.type === "tool") started.set(block.toolUseId, item.at);
      }
    }
  }
  return { started, ended };
}

function endStatus(status: string): AgentStatus {
  return status === "completed" ? "completed" : status === "failed" ? "failed" : "stopped";
}

export function agentsOf(
  model: Pick<ChatModel, "tasks" | "tools" | "agentItems" | "items">,
): AgentRow[] {
  const tasksByTool = new Map<string, TaskInfo>();
  for (const task of Object.values(model.tasks)) {
    if (task.toolUseId) tasksByTool.set(task.toolUseId, task);
  }
  const children = new Map<string, ToolCall[]>();
  for (const tool of Object.values(model.tools)) {
    if (!tool.parentToolUseId) continue;
    const list = children.get(tool.parentToolUseId) ?? [];
    list.push(tool);
    children.set(tool.parentToolUseId, list);
  }
  const rows: AgentRow[] = [];
  const seen = new Set<string>();
  let times: CallTimes | undefined;
  const row = (toolUseId: string, tool: ToolCall | undefined, task: TaskInfo | undefined) => {
    seen.add(toolUseId);
    const input = rec(tool?.input) ?? {};
    const structured = rec(tool?.result?.structured);
    const own = children.get(toolUseId) ?? [];
    const running = [...own].reverse().find((t) => t.status === "running");
    const lastText = lastTextOf(model.agentItems[toolUseId]);
    let status = agentStatus(task, tool);
    let startedAt = task?.startedAt;
    let endedAt = task?.endedAt;
    if (!task && tool) {
      times ??= callTimesOf(model.items);
      startedAt = times.started.get(toolUseId);
      const end = times.ended.get(toolUseId);
      const took = num(structured?.totalDurationMs);
      if (end && status !== "running") status = endStatus(end.status);
      endedAt =
        end?.at ??
        (startedAt !== undefined && took !== undefined && status !== "running"
          ? startedAt + took
          : undefined);
    }
    rows.push({
      toolUseId,
      taskId: task?.type === "codex_subagent" ? undefined : task?.taskId,
      description: task?.description || str(input.description) || tool?.name || "",
      subagentType: task?.subagentType ?? str(input.subagent_type),
      model: str(structured?.resolvedModel) ?? str(input.model),
      status,
      startedAt,
      endedAt,
      toolCount: Math.max(own.length, task?.toolUses ?? 0),
      currentTool: running ? toolLabel(running) : (task?.activity ?? task?.lastToolName),
      lastText,
      prompt: task?.prompt ?? str(input.prompt),
      teammate: task?.type === "in_process_teammate",
    });
  };
  for (const tool of Object.values(model.tools)) {
    if (tool.parentToolUseId || !AGENT_TOOLS.has(tool.name)) continue;
    row(tool.id, tool, tasksByTool.get(tool.id));
  }
  for (const task of Object.values(model.tasks)) {
    if (!AGENT_TASK_TYPES.has(task.type)) continue;
    const id = task.toolUseId ?? task.taskId;
    if (!seen.has(id)) row(id, undefined, task);
  }
  return rows;
}

export function pastAgentsOf(
  history: Pick<ChatModel, "tasks" | "tools" | "agentItems" | "items">,
): AgentRow[] {
  return agentsOf(history).map((agent) =>
    agent.status === "running" ? { ...agent, status: "stopped" } : agent,
  );
}

export function joinAgents(
  past: readonly AgentRow[],
  live: readonly AgentRow[],
  runs: readonly AgentRow[],
): AgentRow[] {
  if (past.length === 0) return runs.length === 0 ? (live as AgentRow[]) : [...live, ...runs];
  const now = new Set(live.map((agent) => agent.toolUseId));
  return [...past.filter((agent) => !now.has(agent.toolUseId)), ...live, ...runs];
}

function toolLabel(tool: ToolCall): string {
  const input = rec(tool.input) ?? {};
  const detail =
    str(input.command) ?? str(input.file_path) ?? str(input.pattern) ?? str(input.description);
  return detail ? `${tool.name} ${detail.split("\n")[0]}` : tool.name;
}

function lastTextOf(items: AssistantItem[] | undefined): string | undefined {
  if (!items) return undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const blocks = items[i].blocks;
    for (let j = blocks.length - 1; j >= 0; j--) {
      const block = blocks[j];
      if (block.type === "text" && block.text.trim()) return block.text.trim();
    }
  }
  return undefined;
}

export function agentTranscript(model: Pick<ChatModel, "agentItems">, agent: AgentRow): ChatItem[] {
  const prompt: UserItem[] = agent.prompt
    ? [
        {
          kind: "user",
          key: `prompt-${agent.toolUseId}`,
          text: agent.prompt,
          images: [],
          state: "taken",
          at: agent.startedAt,
        },
      ]
    : [];
  return [...prompt, ...(model.agentItems[agent.toolUseId] ?? [])];
}

export function jobsOf(model: Pick<ChatModel, "tasks">): TaskInfo[] {
  return Object.values(model.tasks).filter((task) => !AGENT_TASK_TYPES.has(task.type));
}

export function exitCodeOf(summary: string | undefined): number | undefined {
  const code = summary?.match(/exit code (-?\d+)/i)?.[1];
  return code === undefined ? undefined : Number(code);
}

export function jobCommand(
  job: Pick<TaskInfo, "toolUseId">,
  tools: Record<string, ToolCall>,
): string | undefined {
  const tool = job.toolUseId ? tools[job.toolUseId] : undefined;
  return str(rec(tool?.input)?.command);
}

export function jobOutputFile(job: TaskInfo, tools: Record<string, ToolCall>): string | undefined {
  if (job.outputFile) return job.outputFile;
  const text = job.toolUseId ? tools[job.toolUseId]?.result?.text : undefined;
  const path = text?.match(/Output is being written to: (\S+)/)?.[1]?.replace(/\.$/, "");
  return path || undefined;
}

export function jobOutputFiles(
  model: Pick<ChatModel, "tasks">,
  tools: Record<string, ToolCall>,
): string[] {
  return jobsOf(model).flatMap((job) => {
    const path = jobOutputFile(job, tools);
    return path ? [path] : [];
  });
}
