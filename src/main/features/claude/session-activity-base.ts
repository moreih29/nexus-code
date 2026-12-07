import {
  AGENT_MESSAGES_KEPT,
  AGENT_TOOLS_KEPT,
  type AgentRunState,
  ENDED_AGENTS_KEPT,
  SESSION_TOOLS_KEPT,
  type ToolRun,
} from "../../../shared/claude/activity";

import {
  AGENT_CALLS_KEPT,
  AGENT_TOOLS,
  type AgentEntry,
  type AgentListener,
  agentRunOf,
  COMMAND_TOOLS,
  callKey,
  describeTool,
  firstLine,
  homeOf,
  latest,
  latestBy,
  matchesTask,
  optional,
  type Payload,
  push,
  record,
  relative,
  type SaidMessage,
  type SessionEntry,
  STOP_TASK_TOOLS,
  type TaskEnd,
  type TaskLink,
  takeCall,
  text,
  todosOf,
  updateTodo,
  WRITING_TOOLS,
} from "./session-activity-support";

export abstract class SessionActivityBase {
  protected readonly sessions = new Map<string, SessionEntry>();

  protected readonly listeners = new Set<AgentListener>();

  constructor(protected readonly now: () => number = Date.now) {}

  protected sessionOf(workspaceId: string, tabId: string): SessionEntry {
    const key = `${workspaceId}:${tabId}`;
    let session = this.sessions.get(key);
    if (!session) {
      session = {
        workspaceId,
        tabId,
        tools: [],
        toolCount: 0,
        failedCount: 0,
        files: [],
        todos: [],
        agents: new Map(),
        calls: [],
        callsByAgent: new Map(),
        taskLinks: new Map(),
        runs: new Map(),
      };
      this.sessions.set(key, session);
    }
    return session;
  }

  protected saidBy(agent: AgentEntry, said: readonly SaidMessage[]): void {
    if (agent.end !== undefined) return;
    agent.said ??= new Set();
    for (const message of said) {
      const text = message.text.trim();
      if (agent.said.has(message.id) || text === "") continue;
      agent.said.add(message.id);
      agent.messages ??= [];
      agent.messages.push({ at: this.now(), text });
    }
    if (agent.messages && agent.messages.length > AGENT_MESSAGES_KEPT) {
      agent.messages.splice(0, agent.messages.length - AGENT_MESSAGES_KEPT);
    }
  }

  protected agentOf(session: SessionEntry, agentId: string, p: Payload): AgentEntry {
    const known = session.agents.get(agentId);
    if (known) return known;
    const type = text(p.agent_type) ?? "general-purpose";
    const linkedCall = session.callsByAgent.get(agentId);
    const call = linkedCall ?? takeCall(session.calls, type);
    session.callsByAgent.delete(agentId);
    const agent: AgentEntry = {
      id: agentId,
      kind: "subagent",
      type,
      ...(call?.model !== undefined ? { model: call.model } : {}),
      ...(call?.description !== undefined ? { description: call.description } : {}),
      ...(call?.prompt !== undefined ? { prompt: call.prompt } : {}),
      ...(call?.background ? { background: true } : {}),
      start: this.now(),
      state: "running",
      tools: [],
      toolCount: 0,
      failedCount: 0,
      launchToolUseId: linkedCall?.launchToolUseId,
      outputFile: linkedCall?.outputFile,
    };
    session.agents.set(agentId, agent);
    this.emit(session, agent);
    this.finishKnownTask(session, agent);
    return agent;
  }

  protected printStarted(session: SessionEntry, id: string, p: Payload): void {
    const command = latest(
      [session.tools, ...[...session.agents.values()].map((agent) => agent.tools)]
        .flat()
        .filter(
          (tool) => COMMAND_TOOLS.has(tool.name) && (tool.end === undefined || tool.background),
        ),
    );
    const run: AgentEntry = {
      id,
      kind: "print",
      ...(p.program === "codex" ? { program: "codex" as const } : {}),
      ...optional("model", text(p.model)),
      ...optional("endpoint", text(p.endpoint)),
      ...optional("description", command?.note),
      ...optional("prompt", text(p.prompt)),
      start: this.now(),
      state: "running",
      tools: [],
      toolCount: 0,
      failedCount: 0,
      toolsTold: p.tools_told === true,
      ...optional("sessionId", text(p.session_id)),
      ...optional("cwd", text(p.cwd)),
      ...optional("home", homeOf(p.home)),
    };
    session.agents.set(id, run);
    this.emit(session, run);
  }

  protected printRunOf(session: SessionEntry, runId: string): AgentEntry | undefined {
    const run = session.agents.get(session.runs.get(runId) ?? runId);
    return run?.kind === "print" ? run : undefined;
  }

  protected endedPrintOf(
    session: SessionEntry,
    sessionId: string | undefined,
  ): AgentEntry | undefined {
    if (sessionId === undefined) return undefined;
    return latestBy(
      [...session.agents.values()].filter(
        (agent) =>
          agent.kind === "print" && agent.sessionId === sessionId && agent.end !== undefined,
      ),
      (agent) => agent.end ?? 0,
    );
  }

  protected printResumed(session: SessionEntry, run: AgentEntry, runId: string, p: Payload): void {
    session.runs.set(runId, run.id);
    const prompt = text(p.prompt);
    if (prompt !== undefined) run.prompt = prompt;
    run.model = text(p.model) ?? run.model;
    run.endpoint = text(p.endpoint) ?? run.endpoint;
    run.cwd = text(p.cwd) ?? run.cwd;
    run.home = homeOf(p.home) ?? run.home;
    run.toolsTold = p.tools_told === true;
    run.start = this.now();
    delete run.end;
    delete run.answer;
    delete run.exitCode;
    run.watch = undefined;
    this.setAgentState(session, run, "running", true);
  }

  protected toolStarted(session: SessionEntry, agentId: string | undefined, p: Payload): void {
    const name = text(p.tool_name);
    if (name === undefined) return;
    const input = record(p.tool_input);
    const run: ToolRun = {
      id: text(p.tool_use_id) ?? `${name}:${this.now()}`,
      name,
      ...describeTool(name, input, session.cwd),
      start: this.now(),
      ...(input.run_in_background === true ? { background: true } : {}),
    };
    if (agentId) {
      const agent = this.agentOf(session, agentId, p);
      push(agent.tools, run, AGENT_TOOLS_KEPT);
      agent.toolCount++;
      if (agent.state === "permissionPending" && agent.asking !== callKey(p)) {
        agent.asking = undefined;
        this.setAgentState(session, agent, "running");
      }
    } else {
      push(session.tools, run, SESSION_TOOLS_KEPT);
      session.toolCount++;
      if (name === "TodoWrite") session.todos = todosOf(input.todos) ?? session.todos;
    }
    if (name === "TaskUpdate") session.todos = updateTodo(session.todos, input);
    if (AGENT_TOOLS.has(name)) {
      if (session.calls.length >= AGENT_CALLS_KEPT) session.calls.shift();
      session.calls.push({
        type: text(input.subagent_type) ?? "general-purpose",
        ...optional("description", text(input.description)),
        ...optional("prompt", text(input.prompt)),
        ...optional("model", text(input.model)),
        ...(input.run_in_background === true ? { background: true } : {}),
      });
    }
  }

  protected toolEnded(
    session: SessionEntry,
    agentId: string | undefined,
    p: Payload,
    failed: boolean,
  ): void {
    const name = text(p.tool_name);
    const id = text(p.tool_use_id);
    const agent = agentId ? this.agentOf(session, agentId, p) : undefined;
    const tools = agent ? agent.tools : session.tools;
    const run = id === undefined ? undefined : tools.find((tool) => tool.id === id);
    if (run && run.end === undefined) {
      run.end = this.now();
      if (failed) {
        run.failed = true;
        const error = firstLine(text(p.error));
        if (error !== undefined) run.error = error;
        if (agent) agent.failedCount++;
        else session.failedCount++;
      }
    }
    if (agent?.state === "permissionPending" && agent.asking === callKey(p)) {
      agent.asking = undefined;
      this.setAgentState(session, agent, "running");
    }
    if (name === undefined) return;
    const input = record(p.tool_input);
    if (failed) {
      if (AGENT_TOOLS.has(name)) {
        const type = text(input.subagent_type) ?? "general-purpose";
        const description = text(input.description);
        const index = session.calls.findIndex(
          (call) => call.type === type && call.description === description,
        );
        if (index !== -1) session.calls.splice(index, 1);
      }
      return;
    }
    const response = record(p.tool_response);
    const field = WRITING_TOOLS[name];
    const file = field ? text(input[field]) : undefined;
    if (file !== undefined) {
      const shown = relative(file, session.cwd);
      if (!session.files.includes(shown)) session.files.push(shown);
    }
    if (AGENT_TOOLS.has(name)) this.agentToolAnswered(session, input, response, id);
    if (STOP_TASK_TOOLS.has(name)) {
      const taskId = text(response.task_id) ?? text(input.task_id) ?? text(input.shell_id);
      const type = text(response.task_type);
      if (taskId && (!type || type === "local_agent")) {
        this.rememberTask(session, taskId, { ...session.taskLinks.get(taskId), state: "stopped" });
      }
    }
    if (name === "TaskCreate") {
      const task = record(response.task);
      const subject = text(input.subject) ?? text(task.subject);
      if (subject !== undefined) {
        session.todos = [
          ...session.todos,
          {
            ...optional("id", text(task.id)),
            content: subject,
            ...optional("activeForm", text(input.activeForm)),
            status: "pending",
          },
        ];
      }
    }
  }

  protected agentToolAnswered(
    session: SessionEntry,
    input: Payload,
    response: Payload,
    toolUseId: string | undefined,
  ): void {
    const agentId = text(response.agentId);
    if (agentId === undefined) return;
    const model = text(response.resolvedModel);
    const background = response.status === "async_launched";
    const outputFile = text(response.outputFile);
    const started = session.agents.get(agentId);
    if (started) {
      if (background) started.background = true;
      if (model !== undefined) started.model = model;
      if (toolUseId) started.launchToolUseId = toolUseId;
      if (outputFile) started.outputFile = outputFile;
      this.finishKnownTask(session, started);
      return;
    }
    const type = text(input.subagent_type) ?? "general-purpose";
    const call = takeCall(session.calls, type, text(input.description));
    if (call || background) {
      session.callsByAgent.set(agentId, {
        ...call,
        type,
        model: model ?? call?.model,
        background: background || call?.background,
        launchToolUseId: toolUseId,
        outputFile,
      });
      if (session.callsByAgent.size > AGENT_CALLS_KEPT) {
        const oldest = session.callsByAgent.keys().next().value;
        if (oldest !== undefined) session.callsByAgent.delete(oldest);
      }
    }
  }

  protected finishKnownTask(session: SessionEntry, agent: AgentEntry): void {
    for (const [id, link] of session.taskLinks) {
      if (!link.state || !matchesTask(agent, id, link)) continue;
      this.finishAgent(session, agent, link.state);
      this.pruneAgents(session);
      return;
    }
  }

  protected setAgentState(
    session: SessionEntry,
    agent: AgentEntry,
    state: AgentRunState,
    force = false,
  ): void {
    if (agent.state === state && !force) return;
    agent.state = state;
    this.emit(session, agent);
  }

  protected emit(session: SessionEntry, agent: AgentEntry): void {
    const run = agentRunOf(agent);
    for (const listener of this.listeners) listener(session.workspaceId, session.tabId, run);
  }

  protected endOpenTools(tools: ToolRun[]): void {
    const now = this.now();
    for (const tool of tools) if (tool.end === undefined && !tool.background) tool.end = now;
  }

  protected endForegroundAgents(session: SessionEntry): void {
    for (const agent of session.agents.values()) {
      if (agent.end === undefined && !agent.background && agent.kind !== "print") {
        this.stopAgent(session, agent);
      }
    }
    this.pruneAgents(session);
  }

  protected drop(key: string): void {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    for (const agent of session.agents.values()) {
      if (agent.end === undefined) this.stopAgent(session, agent);
    }
  }

  protected stopAgent(session: SessionEntry, agent: AgentEntry): void {
    this.finishAgent(session, agent, "stopped");
  }

  protected finishAgent(session: SessionEntry, agent: AgentEntry, state: TaskEnd): void {
    if (agent.end !== undefined) return;
    agent.end = this.now();
    agent.asking = undefined;
    agent.watch = undefined;
    this.endOpenTools(agent.tools);
    this.setAgentState(session, agent, state, true);
  }

  protected pruneAgents(session: SessionEntry): void {
    const ended = [...session.agents.values()]
      .filter((agent) => agent.end !== undefined)
      .sort((a, b) => (b.end ?? 0) - (a.end ?? 0));
    for (const agent of ended.slice(ENDED_AGENTS_KEPT)) session.agents.delete(agent.id);
    for (const [runId, agentId] of session.runs) {
      if (!session.agents.has(agentId)) session.runs.delete(runId);
    }
  }

  protected abstract rememberTask(session: SessionEntry, taskId: string, link: TaskLink): void;
}
