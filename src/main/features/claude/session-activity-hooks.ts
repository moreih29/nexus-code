import { AGENT_MESSAGES_KEPT, AGENT_TOOLS_KEPT } from "../../../shared/claude/activity";
import { SessionActivityBase } from "./session-activity-base";
import {
  callKey,
  describeTool,
  firstLine,
  matchesTask,
  type Payload,
  push,
  record,
  type SaidMessage,
  type SessionEntry,
  TASK_LINKS_KEPT,
  type TaskLink,
  taskEndOf,
  text,
  toldBefore,
} from "./session-activity-support";

export abstract class SessionActivityHooks extends SessionActivityBase {
  noteHook(
    workspaceId: string,
    tabId: string,
    subcommand: string,
    payload: unknown,
    agentMessages?: readonly SaidMessage[],
  ): void {
    const p: Payload = typeof payload === "object" && payload !== null ? (payload as Payload) : {};
    const key = `${workspaceId}:${tabId}`;
    if (subcommand === "session-end") {
      this.drop(key);
      return;
    }
    if (subcommand === "session-start") {
      if (p.source !== "compact") this.drop(key);
    }
    const session = this.sessionOf(workspaceId, tabId);
    if (typeof p.cwd === "string" && p.cwd !== "") session.cwd = p.cwd;
    if (typeof p.session_id === "string" && p.session_id !== "") session.sessionId = p.session_id;
    const agentId = typeof p.agent_id === "string" && p.agent_id !== "" ? p.agent_id : undefined;
    if (agentId && agentMessages && agentMessages.length > 0) {
      this.saidBy(this.agentOf(session, agentId, p), agentMessages);
    }

    switch (subcommand) {
      case "user-prompt-submit":
        this.endOpenTools(session.tools);
        this.endForegroundAgents(session);
        session.turnStart = this.now();
        session.toolCount = 0;
        session.failedCount = 0;
        session.files = [];
        break;
      case "stop":
      case "stop-failure":
        this.endOpenTools(session.tools);
        break;
      case "pre-tool-use":
        this.toolStarted(session, agentId, p);
        break;
      case "post-tool-use":
      case "post-tool-use-failure":
        this.toolEnded(session, agentId, p, subcommand === "post-tool-use-failure");
        break;
      case "permission-request":
        if (agentId) {
          const agent = this.agentOf(session, agentId, p);
          agent.asking = callKey(p);
          this.setAgentState(session, agent, "permissionPending");
        }
        break;
      case "subagent-start":
        if (agentId) this.agentOf(session, agentId, p);
        break;
      case "subagent-stop":
        if (agentId) {
          const agent = this.agentOf(session, agentId, p);
          const answer = text(p.last_assistant_message);
          if (answer !== undefined) agent.answer = answer;
          this.finishAgent(session, agent, "completed");
          this.pruneAgents(session);
        }
        break;
    }
  }

  noteTask(workspaceId: string, tabId: string, message: Payload): void {
    const taskId = text(message.task_id);
    const type = text(message.task_type);
    const state = taskEndOf(message.status);
    if (
      !taskId ||
      (type && type !== "local_agent") ||
      (message.subtype !== "task_started" && !state)
    )
      return;
    const existing = this.sessions.get(`${workspaceId}:${tabId}`);
    if (!existing && type !== "local_agent") return;
    const session = existing ?? this.sessionOf(workspaceId, tabId);
    const sessionId = text(message.session_id);
    if (sessionId && session.sessionId && sessionId !== session.sessionId) return;
    session.sessionId ??= sessionId;
    const runId = text(message.run_id);
    const previous = session.taskLinks.get(taskId);
    const differentRun = runId && previous?.runId && runId !== previous.runId;
    if (differentRun && message.subtype !== "task_started") return;
    const link = differentRun ? undefined : previous;
    this.rememberTask(session, taskId, {
      toolUseId: text(message.tool_use_id) ?? link?.toolUseId,
      outputFile: text(message.output_file) ?? link?.outputFile,
      runId: runId ?? link?.runId,
      state: state ?? link?.state,
    });
  }

  protected rememberTask(session: SessionEntry, taskId: string, link: TaskLink): void {
    session.taskLinks.delete(taskId);
    session.taskLinks.set(taskId, link);
    if (session.taskLinks.size > TASK_LINKS_KEPT) {
      const oldest = session.taskLinks.keys().next().value;
      if (oldest !== undefined) session.taskLinks.delete(oldest);
    }
    if (!link.state) return;
    const agent = [...session.agents.values()].find((agent) => matchesTask(agent, taskId, link));
    if (agent) {
      this.finishAgent(session, agent, link.state);
      this.pruneAgents(session);
    }
  }

  notePrint(workspaceId: string, tabId: string, frame: string, payload: unknown): void {
    const p = record(payload);
    const id = text(p.run_id);
    if (id === undefined) return;
    const session = this.sessionOf(workspaceId, tabId);
    if (frame === "print-start") {
      if (session.agents.has(id) || session.runs.has(id)) return;
      const earlier =
        p.resumed === true ? this.endedPrintOf(session, text(p.session_id)) : undefined;
      if (earlier) this.printResumed(session, earlier, id, p);
      else this.printStarted(session, id, p);
      return;
    }
    const run = this.printRunOf(session, id);
    if (run === undefined || run.end !== undefined) return;
    switch (frame) {
      case "print-init": {
        const model = text(p.model);
        if (model !== undefined) run.model = model;
        run.endpoint = text(p.endpoint) ?? run.endpoint;
        run.cwd = text(p.cwd) ?? run.cwd;
        run.sessionId ??= text(p.session_id);
        run.prompt = text(p.prompt) ?? run.prompt;
        if (p.tools_told === true) run.toolsTold = true;
        break;
      }
      case "print-tool-use": {
        const name = text(p.tool_name);
        if (name === undefined) break;
        const input = record(p.tool_input);
        push(
          run.tools,
          {
            id: text(p.tool_use_id) ?? `${name}:${this.now()}`,
            name,
            ...describeTool(name, input, run.cwd ?? session.cwd),
            start: this.now(),
            ...(input.run_in_background === true ? { background: true } : {}),
          },
          AGENT_TOOLS_KEPT,
        );
        run.toolCount++;
        break;
      }
      case "print-tool-result": {
        const toolId = text(p.tool_use_id);
        const tool = run.tools.find((tool) => tool.id === toolId);
        if (!tool || tool.end !== undefined) break;
        tool.end = this.now();
        const took = p.duration_ms;
        if (typeof took === "number" && took > 0) {
          tool.start = Math.max(Math.min(tool.start, tool.end - took), toldBefore(run, tool));
        }
        if (p.is_error === true) {
          tool.failed = true;
          const error = firstLine(text(p.error));
          if (error !== undefined) tool.error = error;
          run.failedCount++;
        }
        break;
      }
      case "print-text": {
        const said = text(p.text);
        if (said === undefined) break;
        run.messages ??= [];
        run.messages.push({ at: this.now(), text: said });
        if (run.messages.length > AGENT_MESSAGES_KEPT) {
          run.messages.splice(0, run.messages.length - AGENT_MESSAGES_KEPT);
        }
        break;
      }
      case "print-end": {
        const answer = text(p.answer);
        if (answer !== undefined) run.answer = answer;
        const code = p.exit_code;
        if (typeof code === "number" && Number.isInteger(code)) run.exitCode = code;
        run.end = this.now();
        run.watch = undefined;
        this.endOpenTools(run.tools);
        const state =
          text(p.signal) !== undefined ? "stopped" : run.exitCode === 0 ? "completed" : "failed";
        this.setAgentState(session, run, state, true);
        this.pruneAgents(session);
        break;
      }
      case "print-gone":
        this.stopAgent(session, run);
        this.pruneAgents(session);
        break;
    }
  }
}
