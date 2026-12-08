import type { SessionActivity } from "../../../shared/claude/activity";
import { SessionActivityHooks } from "./session-activity-hooks";
import {
  type AgentListener,
  optional,
  type PrintRunSource,
  snapshotOf,
} from "./session-activity-support";

export class SessionActivityLog extends SessionActivityHooks {
  notePrintWatch(workspaceId: string, tabId: string, runId: string, hookId: string): void {
    const session = this.sessions.get(`${workspaceId}:${tabId}`);
    const run = session && this.printRunOf(session, runId);
    if (run !== undefined && run.end === undefined) run.watch = hookId;
  }

  printWatch(workspaceId: string, tabId: string, agentId: string): string | undefined {
    const agent = this.sessions.get(`${workspaceId}:${tabId}`)?.agents.get(agentId);
    return agent?.kind === "print" && agent.end === undefined ? agent.watch : undefined;
  }

  printRunSource(workspaceId: string, tabId: string, runId: string): PrintRunSource | undefined {
    const agent = this.sessions.get(`${workspaceId}:${tabId}`)?.agents.get(runId);
    if (agent?.kind !== "print") return undefined;
    return {
      program: agent.program === "codex" ? "codex" : "claude",
      running: agent.end === undefined,
      ...optional("sessionId", agent.sessionId),
      ...optional("home", agent.home),
      ...optional("cwd", agent.cwd),
    };
  }

  noteAnswered(
    workspaceId: string,
    tabId: string,
    agentId: string | undefined,
    tool: string,
    target: string | undefined,
    denied: boolean,
  ): void {
    const session = this.sessions.get(`${workspaceId}:${tabId}`);
    if (!session) return;
    const agent = agentId === undefined ? undefined : session.agents.get(agentId);
    if (denied) {
      const tools = agent ? agent.tools : session.tools;
      const run = [...tools]
        .reverse()
        .find((run) => run.end === undefined && run.name === tool && run.target === target);
      if (run) {
        run.end = this.now();
        run.denied = true;
      }
    }
    if (agent?.state !== "permissionPending") return;
    agent.asking = undefined;
    this.setAgentState(session, agent, "running");
  }

  noteTurnOver(workspaceId: string, tabId: string): void {
    const session = this.sessions.get(`${workspaceId}:${tabId}`);
    if (session) this.endOpenTools(session.tools);
  }

  get(workspaceId: string, tabId: string): SessionActivity | null {
    const session = this.sessions.get(`${workspaceId}:${tabId}`);
    return session ? snapshotOf(session) : null;
  }

  list(workspaceIds: readonly string[]): SessionActivity[] {
    const wanted = new Set(workspaceIds);
    return [...this.sessions.values()]
      .filter((session) => wanted.has(session.workspaceId))
      .map(snapshotOf);
  }

  clear(workspaceId: string, tabId: string): void {
    this.drop(`${workspaceId}:${tabId}`);
  }

  clearWorkspace(workspaceId: string): void {
    for (const [key, session] of this.sessions) {
      if (session.workspaceId === workspaceId) this.drop(key);
    }
  }

  onAgentChange(listener: AgentListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
