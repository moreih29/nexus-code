import { tabHookToken } from "../workspace/tab-token";
import { AgentPtyHostEvents } from "./agent-host-events";
import {
  type AgentPtyHostOptions,
  type AgentPtyWorkspaceManager,
  type AgentSpawnResult,
  ackParamsFromArgs,
  type EventCallback,
  log,
  sessionKey,
  workspaceTabFromArgs,
} from "./agent-host-support";
import { claudeSettingsEnv } from "./claude-settings-env";
import { RequestGate } from "./request-gate";
import type { PtyHostHandle } from "./types";

class AgentPtyHostHandle extends AgentPtyHostEvents implements PtyHostHandle {
  private readonly gate = new RequestGate();

  async call(method: string, args: unknown): Promise<unknown> {
    if (this.disposed) {
      if (method === "spawn") {
        throw new Error("PTY agent host disposed");
      }
      return undefined;
    }

    const { workspaceId, tabId } = workspaceTabFromArgs(args, method);

    if (method === "spawn") return this.spawn(args, workspaceId, tabId);
    if (method === "kill") return this.kill(workspaceId, tabId);

    const channel = await this.tryChannelForWorkspace(workspaceId);
    if (!channel) return undefined;

    if (method === "write" && this.heldWorkspaces.has(workspaceId)) {
      return undefined;
    }

    switch (method) {
      case "write":
        return this.gate.run(workspaceId, () => channel.call("pty.write", args));
      case "resize":
        return this.gate.run(workspaceId, () => channel.call("pty.resize", args));
      case "ack":
        return channel.call("pty.ack", ackParamsFromArgs(args, workspaceId, tabId));
      case "foregroundProcess":
        return this.gate.run(workspaceId, () => channel.call("pty.foregroundProcess", args));
      default:
        throw new Error(`agentPtyHost.call: unknown method: ${method}`);
    }
  }

  on(event: string, cb: EventCallback): () => void {
    let listeners = this.listeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(event, listeners);
    }
    listeners.add(cb);
    return () => listeners?.delete(cb);
  }

  isAlive(): boolean {
    return !this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeProviderReady();
    const activeSessions = Array.from(this.sessions.values());
    for (const session of activeSessions) {
      this.emitExit(session.workspaceId, session.tabId, null);
    }
    for (const subscription of this.subscriptions.values()) {
      for (const dispose of subscription.disposers) dispose();
    }
    this.subscriptions.clear();
    this.sessions.clear();
    this.sessionsByWorkspace.clear();
    this.heldWorkspaces.clear();
    this.unwanted.clear();
    for (const resolve of this.exitWaiters.values()) resolve();
    this.exitWaiters.clear();
    this.listeners.clear();
  }

  protected spawn(args: unknown, workspaceId: string, tabId: string): Promise<AgentSpawnResult> {
    const key = sessionKey(workspaceId, tabId);
    const wasUnwanted = this.isUnwanted(workspaceId, tabId);
    this.settleUnwanted(workspaceId, tabId);
    this.spawning.add(key);
    let sent = false;
    const run = this.runTabOp(key, async () => {
      if (this.isUnwanted(workspaceId, tabId)) {
        throw new Error("terminal closed before it started");
      }
      const channel = await this.channelForWorkspace(workspaceId);
      if (this.isUnwanted(workspaceId, tabId)) {
        throw new Error("terminal closed before it started");
      }
      const spawn = args as { env?: Record<string, string> };
      const env = spawn.env;
      const hooks =
        env?.NEXUS_WRAPPER_SELF_DIR && this.workspaceManager.getSpawnHookInfo
          ? await this.workspaceManager.getSpawnHookInfo(workspaceId, channel)
          : null;
      if (this.isUnwanted(workspaceId, tabId)) {
        throw new Error("terminal closed before it started");
      }
      this.rememberSession(workspaceId, tabId);
      const settled = env === undefined ? undefined : claudeSettingsEnv(env, hooks !== null);
      let result: AgentSpawnResult;
      try {
        sent = true;
        result = await this.gate.run(workspaceId, () =>
          channel.call<AgentSpawnResult>(
            "pty.spawn",
            hooks
              ? {
                  ...spawn,
                  env: {
                    ...settled,
                    NEXUS_AGENT_SOCKET: hooks.socketPath,
                    NEXUS_HOOK_TOKEN: tabHookToken(hooks, workspaceId, tabId),
                  },
                }
              : settled === env
                ? args
                : { ...spawn, env: settled },
          ),
        );
      } catch (error) {
        this.deleteSession(workspaceId, tabId);
        throw error;
      }
      if (result.attached && this.sessions.has(key)) {
        channel.call("pty.replay", { workspaceId, tabId }).catch((err) => {
          log.warn(`pty.replay failed for ${workspaceId}:${tabId}: ${(err as Error).message}`);
        });
      }
      log.info(
        `a terminal started (tab=${key}, pid=${result.pid}${result.attached ? ", already running" : ""})`,
      );
      return {
        pid: result.pid,
        ...(result.attached ? { attached: true } : {}),
        ...(result.followsCursor ? { followsCursor: true } : {}),
      };
    });
    void run.then(
      () => this.spawning.delete(key),
      () => {
        this.spawning.delete(key);
        if (wasUnwanted || sent) this.markUnwanted(workspaceId, tabId);
      },
    );
    return run;
  }
}

export function startAgentPtyHost(
  workspaceManager: AgentPtyWorkspaceManager,
  options: AgentPtyHostOptions = {},
): PtyHostHandle {
  return new AgentPtyHostHandle(workspaceManager, options);
}
