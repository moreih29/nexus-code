import {
  ACTIVITY_TEXT_MAX_CHARS,
  type AgentRun,
  type SessionActivity,
  type Todo,
  type ToolRun,
} from "../../../shared/claude/activity";
import { shownPath } from "../../../shared/fs/relative-path";
import { cutText } from "../../../shared/util/cut-text";

export const AGENT_TOOLS = new Set(["Agent", "Task"]);
export const STOP_TASK_TOOLS = new Set(["TaskStop", "KillShell", "KillBash"]);
export const AGENT_CALLS_KEPT = 16;
export const TASK_LINKS_KEPT = 128;
export const COMMAND_TOOLS = new Set(["Bash", "PowerShell"]);
export const WRITING_TOOLS: Readonly<Record<string, string>> = {
  Edit: "file_path",
  MultiEdit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
};

interface AgentCall {
  readonly type: string;
  readonly description?: string;
  readonly prompt?: string;
  readonly background?: boolean;
  readonly model?: string;
  readonly launchToolUseId?: string;
  readonly outputFile?: string;
}

export type TaskEnd = "completed" | "failed" | "stopped";

export interface TaskLink {
  toolUseId?: string;
  outputFile?: string;
  runId?: string;
  state?: TaskEnd;
}

export interface AgentEntry extends Omit<AgentRun, "tools"> {
  tools: ToolRun[];
  asking?: string;
  cwd?: string;
  home?: string;
  watch?: string;
  said?: Set<string>;
  launchToolUseId?: string;
  outputFile?: string;
}

export interface SaidMessage {
  id: string;
  text: string;
}

export interface SessionEntry {
  readonly workspaceId: string;
  readonly tabId: string;
  sessionId?: string;
  cwd?: string;
  turnStart?: number;
  tools: ToolRun[];
  toolCount: number;
  failedCount: number;
  files: string[];
  todos: Todo[];
  agents: Map<string, AgentEntry>;
  calls: AgentCall[];
  callsByAgent: Map<string, AgentCall>;
  taskLinks: Map<string, TaskLink>;
  runs: Map<string, string>;
}

export interface PrintRunSource {
  program: "claude" | "codex";
  running: boolean;
  sessionId?: string;
  home?: string;
  cwd?: string;
}

export type AgentListener = (workspaceId: string, tabId: string, agent: AgentRun) => void;

export type Payload = Record<string, unknown>;

export function matchesTask(agent: AgentEntry, taskId: string, link: TaskLink): boolean {
  if (agent.kind !== "subagent") return false;
  if (agent.launchToolUseId && link.toolUseId) return agent.launchToolUseId === link.toolUseId;
  if (agent.outputFile && link.outputFile) return agent.outputFile === link.outputFile;
  return agent.background === true && agent.id === taskId;
}

export function taskEndOf(status: unknown): TaskEnd | undefined {
  if (status === "completed" || status === "failed" || status === "stopped") return status;
  return status === "killed" ? "stopped" : undefined;
}

export function snapshotOf(session: SessionEntry): SessionActivity {
  const agents = [...session.agents.values()];
  const running = agents.filter((a) => a.end === undefined).sort((a, b) => a.start - b.start);
  const ended = agents
    .filter((a) => a.end !== undefined)
    .sort((a, b) => (b.end ?? 0) - (a.end ?? 0));
  return {
    workspaceId: session.workspaceId,
    tabId: session.tabId,
    ...(session.sessionId !== undefined ? { sessionId: session.sessionId } : {}),
    ...(session.turnStart !== undefined ? { turnStart: session.turnStart } : {}),
    tools: session.tools.map((tool) => ({ ...tool })),
    toolCount: session.toolCount,
    failedCount: session.failedCount,
    files: [...session.files],
    todos: session.todos.map((todo) => ({ ...todo })),
    agents: [...running, ...ended].map(agentRunOf),
  };
}

export function agentRunOf(agent: AgentEntry): AgentRun {
  const {
    asking: _asking,
    cwd: _cwd,
    home: _home,
    watch: _watch,
    said: _said,
    launchToolUseId: _launch,
    outputFile: _file,
    tools,
    messages,
    ...run
  } = agent;
  return {
    ...run,
    tools: tools.map((tool) => ({ ...tool })),
    ...(messages ? { messages: messages.map((message) => ({ ...message })) } : {}),
  };
}

export function describeTool(
  name: string,
  input: Payload,
  cwd: string | undefined,
): { target?: string; note?: string } {
  const field = (key: string) => text(input[key]);
  const path = (key: string) => {
    const value = field(key);
    return value === undefined ? undefined : relative(value, cwd);
  };
  let target: string | undefined;
  let note: string | undefined;
  switch (name) {
    case "Bash":
    case "PowerShell":
      target = field("command");
      note = field("description");
      break;
    case "Read":
    case "Edit":
    case "MultiEdit":
    case "Write":
      target = path("file_path");
      break;
    case "NotebookEdit":
      target = path("notebook_path");
      break;
    case "Grep": {
      const pattern = field("pattern");
      const where = path("path");
      target = pattern === undefined ? where : where ? `"${pattern}" · ${where}` : `"${pattern}"`;
      break;
    }
    case "Glob":
      target = field("pattern");
      break;
    case "WebFetch":
      target = field("url");
      break;
    case "WebSearch":
      target = field("query");
      break;
    case "Agent":
    case "Task":
      target = field("description");
      note = field("subagent_type");
      break;
    case "Skill":
      target = field("skill") ?? field("command");
      break;
    case "TaskCreate":
      target = field("subject");
      break;
    case "TaskUpdate": {
      const id = field("taskId");
      const status = field("status");
      target = id === undefined ? status : status ? `#${id} ${status}` : `#${id}`;
      break;
    }
    case "TodoWrite":
      break;
    default:
      target = firstText(input);
  }
  return { ...optional("target", target), ...optional("note", note) };
}

export function todosOf(value: unknown): Todo[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item): Todo[] => {
    const todo = record(item);
    const content = text(todo.content);
    const status = todoStatus(todo.status);
    return content === undefined || status === undefined
      ? []
      : [{ content, ...optional("activeForm", text(todo.activeForm)), status }];
  });
}

export function updateTodo(todos: Todo[], input: Payload): Todo[] {
  const id = text(input.taskId);
  if (id === undefined) return todos;
  if (input.status === "deleted") return todos.filter((todo) => todo.id !== id);
  return todos.map((todo) => {
    if (todo.id !== id) return todo;
    const status = todoStatus(input.status) ?? todo.status;
    const content = text(input.subject) ?? todo.content;
    const activeForm = text(input.activeForm) ?? todo.activeForm;
    return { ...todo, content, status, ...optional("activeForm", activeForm) };
  });
}

function todoStatus(value: unknown): Todo["status"] | undefined {
  return value === "pending" || value === "in_progress" || value === "completed"
    ? value
    : undefined;
}

export function takeCall(
  calls: AgentCall[],
  type: string,
  description?: string,
): AgentCall | undefined {
  const index = [
    (c: AgentCall) =>
      c.type === type && (description === undefined || c.description === description),
    (c: AgentCall) => c.type === type,
    () => true,
  ]
    .map((matches) => calls.findIndex(matches))
    .find((i) => i !== -1);
  if (index === undefined) return undefined;
  return calls.splice(index, 1)[0];
}

export function callKey(p: Payload): string {
  return `${text(p.tool_name) ?? ""}\0${JSON.stringify(p.tool_input ?? null)}`;
}

export function relative(path: string, cwd: string | undefined): string {
  return cwd ? shownPath(path, cwd) : path;
}

export function latest(tools: readonly ToolRun[]): ToolRun | undefined {
  return tools.reduce<ToolRun | undefined>(
    (last, tool) => (last === undefined || tool.start >= last.start ? tool : last),
    undefined,
  );
}

export function latestBy<T>(items: readonly T[], when: (item: T) => number): T | undefined {
  return items.reduce<T | undefined>(
    (last, item) => (last === undefined || when(item) >= when(last) ? item : last),
    undefined,
  );
}

export function toldBefore(run: Pick<AgentEntry, "messages" | "tools">, tool: ToolRun): number {
  let at = 0;
  for (const message of run.messages ?? []) {
    if (message.at <= tool.start) at = Math.max(at, message.at);
  }
  for (const other of run.tools) {
    if (other === tool) break;
    at = Math.max(at, other.start);
  }
  return at;
}

export function push(tools: ToolRun[], run: ToolRun, kept: number): void {
  tools.push(run);
  if (tools.length > kept) tools.splice(0, tools.length - kept);
}

export function record(value: unknown): Payload {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Payload)
    : {};
}

export function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  return trimmed.length > ACTIVITY_TEXT_MAX_CHARS
    ? `${cutText(trimmed, ACTIVITY_TEXT_MAX_CHARS)}…`
    : trimmed;
}

const HOME_MAX_CHARS = 4096;

export function homeOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "" || value.length > HOME_MAX_CHARS) return undefined;
  return value;
}

export function firstLine(value: string | undefined): string | undefined {
  return value
    ?.split("\n")
    .find((line) => line.trim() !== "")
    ?.trim();
}

function firstText(input: Payload): string | undefined {
  for (const value of Object.values(input)) {
    const found = text(value);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function optional<K extends string>(
  key: K,
  value: string | undefined,
): { [P in K]?: string } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: string };
}
