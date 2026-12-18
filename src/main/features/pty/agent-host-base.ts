import { TextDecoder } from "node:util";
import type { AgentChannel } from "../../infra/agent/channel";
import { closeAgentPagesOf } from "../browser/agent-pages";

import {
  type AgentPtyHostOptions,
  type AgentPtySession,
  type AgentPtyWorkspaceManager,
  type EventCallback,
  KILL_EXIT_WAIT_MS,
  log,
  sessionKey,
  type WorkspaceSubscription,
} from "./agent-host-support";

export abstract class AgentPtyHostBase {
  protected readonly listeners = new Map<string, Set<EventCallback>>();

  protected readonly sessions = new Map<string, AgentPtySession>();

  protected readonly sessionsByWorkspace = new Map<string, Set<string>>();

  protected readonly subscriptions = new Map<string, WorkspaceSubscription>();

  protected readonly heldWorkspaces = new Set<string>();

  protected readonly unwanted = new Map<string, Set<string>>();

  protected readonly tabOps = new Map<string, Promise<unknown>>();

  protected readonly spawning = new Set<string>();

  protected readonly exitWaiters = new Map<string, () => void>();

  protected disposed = false;

  protected readonly disposeProviderReady: () => void;

  constructor(
    protected readonly workspaceManager: AgentPtyWorkspaceManager,
    protected readonly options: AgentPtyHostOptions = {},
  ) {
    this.disposeProviderReady =
      workspaceManager.onProviderReady?.((workspaceId) => {
        if (this.disposed) return;
        void this.tryChannelForWorkspace(workspaceId)
          .then((channel) => {
            if (!channel || this.disposed || this.heldWorkspaces.has(workspaceId)) return;
            return this.syncSessions(workspaceId, channel, new Set());
          })
          .catch((err: unknown) => {
            log.warn(`subscribe failed for ${workspaceId}: ${(err as Error).message}`);
          });
      }) ?? (() => {});
  }

  protected async kill(workspaceId: string, tabId: string): Promise<undefined> {
    this.markUnwanted(workspaceId, tabId);
    closeAgentPagesOf(workspaceId, tabId);
    if (this.sessions.has(sessionKey(workspaceId, tabId))) {
      log.info(`a terminal was closed (tab=${sessionKey(workspaceId, tabId)})`);
    }
    this.deleteSession(workspaceId, tabId);
    await this.runTabOp(sessionKey(workspaceId, tabId), () =>
      this.sendKill(workspaceId, tabId, () => this.tryChannelForWorkspace(workspaceId)),
    );
    return undefined;
  }

  protected async sendKill(
    workspaceId: string,
    tabId: string,
    getChannel: () => Promise<AgentChannel | null>,
  ): Promise<boolean> {
    try {
      const channel = await getChannel();
      if (!channel) {
        this.settleUnwanted(workspaceId, tabId);
        return false;
      }
      await channel.call("pty.kill", { workspaceId, tabId });
      this.settleUnwanted(workspaceId, tabId);
      return true;
    } catch (err) {
      log.warn(
        `pty.kill failed for ${workspaceId}:${tabId}; sent again once the agent is reached: ${(err as Error).message}`,
      );
      return false;
    }
  }

  protected async killListedSession(
    workspaceId: string,
    tabId: string,
    channel: AgentChannel,
  ): Promise<void> {
    const key = sessionKey(workspaceId, tabId);
    let timer: NodeJS.Timeout | undefined;
    const exited = new Promise<void>((resolve) => {
      this.exitWaiters.set(key, resolve);
      timer = setTimeout(resolve, KILL_EXIT_WAIT_MS);
    });
    try {
      if (await this.sendKill(workspaceId, tabId, async () => channel)) await exited;
    } finally {
      clearTimeout(timer);
      this.exitWaiters.delete(key);
    }
  }

  protected runTabOp<T>(key: string, op: () => Promise<T>): Promise<T> {
    const previous = this.tabOps.get(key) ?? Promise.resolve();
    const run = previous.then(op, op);
    const settled = run.then(
      () => {},
      () => {},
    );
    this.tabOps.set(key, settled);
    void settled.then(() => {
      if (this.tabOps.get(key) === settled) this.tabOps.delete(key);
    });
    return run;
  }

  protected isUnwanted(workspaceId: string, tabId: string): boolean {
    return this.unwanted.get(workspaceId)?.has(tabId) === true;
  }

  protected markUnwanted(workspaceId: string, tabId: string): void {
    let tabIds = this.unwanted.get(workspaceId);
    if (!tabIds) {
      tabIds = new Set();
      this.unwanted.set(workspaceId, tabIds);
    }
    tabIds.add(tabId);
  }

  protected settleUnwanted(workspaceId: string, tabId: string): void {
    const tabIds = this.unwanted.get(workspaceId);
    if (!tabIds) return;
    tabIds.delete(tabId);
    if (tabIds.size === 0) this.unwanted.delete(workspaceId);
  }

  protected endSession(workspaceId: string, tabId: string): void {
    this.markUnwanted(workspaceId, tabId);
    this.emitExit(workspaceId, tabId, null);
  }

  hasWorkspaceSessions(workspaceId: string): boolean {
    if (this.sessionsByWorkspace.get(workspaceId)?.size) return true;
    const prefix = sessionKey(workspaceId, "");
    return [...this.spawning].some((key) => key.startsWith(prefix));
  }

  closeWorkspaceSessions(workspaceId: string): void {
    const tabIds = Array.from(this.sessionsByWorkspace.get(workspaceId) ?? []);
    for (const tabId of tabIds) {
      this.emitExit(workspaceId, tabId, null);
    }
    this.heldWorkspaces.delete(workspaceId);
    this.unwanted.delete(workspaceId);
    const subscription = this.subscriptions.get(workspaceId);
    if (subscription) {
      for (const dispose of subscription.disposers) dispose();
      this.subscriptions.delete(workspaceId);
    }
  }

  async restoreAfterReauth(workspaceId: string): Promise<void> {
    const channel = await this.workspaceManager.tryGetAgentChannel(workspaceId);
    if (!channel) {
      this.releaseHeld(workspaceId);
      return;
    }
    await channel.ready;
    this.subscribeWorkspace(workspaceId, channel);
    if (!this.heldWorkspaces.has(workspaceId)) return;
    this.heldWorkspaces.delete(workspaceId);
    await this.syncSessions(workspaceId, channel, this.liveTabIds(workspaceId));
  }

  releaseHeld(workspaceId: string): void {
    if (!this.heldWorkspaces.has(workspaceId)) return;
    this.heldWorkspaces.delete(workspaceId);
    for (const tabId of this.liveTabIds(workspaceId)) {
      this.emit("expired", { workspaceId, tabId });
      this.endSession(workspaceId, tabId);
    }
  }

  protected async channelForWorkspace(workspaceId: string): Promise<AgentChannel> {
    const channel = await this.workspaceManager.getAgentChannel(workspaceId);
    await channel.ready;
    this.subscribeWorkspace(workspaceId, channel);
    return channel;
  }

  protected async tryChannelForWorkspace(workspaceId: string): Promise<AgentChannel | null> {
    const channel = await this.workspaceManager.tryGetAgentChannel(workspaceId);
    if (!channel) return null;
    await channel.ready;
    this.subscribeWorkspace(workspaceId, channel);
    return channel;
  }

  protected liveTabIds(workspaceId: string): Set<string> {
    return new Set(this.sessionsByWorkspace.get(workspaceId) ?? []);
  }

  protected rememberSession(workspaceId: string, tabId: string): void {
    const key = sessionKey(workspaceId, tabId);
    if (!this.sessions.has(key)) {
      this.sessions.set(key, {
        workspaceId,
        tabId,
        decoder: new TextDecoder("utf-8"),
      });
    }

    let tabIds = this.sessionsByWorkspace.get(workspaceId);
    if (!tabIds) {
      tabIds = new Set();
      this.sessionsByWorkspace.set(workspaceId, tabIds);
    }
    tabIds.add(tabId);
  }

  protected emitExit(workspaceId: string, tabId: string, code: number | null): void {
    const session = this.sessions.get(sessionKey(workspaceId, tabId));
    if (session) {
      log.info(`a terminal ended (tab=${sessionKey(workspaceId, tabId)}, code=${String(code)})`);
      closeAgentPagesOf(workspaceId, tabId);
      const tail = session.decoder.decode();
      if (tail.length > 0) {
        this.emit("data", { workspaceId, tabId, chunk: tail });
      }
    }
    this.deleteSession(workspaceId, tabId);
    this.emit("exit", { workspaceId, tabId, code });
  }

  protected deleteSession(workspaceId: string, tabId: string): void {
    this.sessions.delete(sessionKey(workspaceId, tabId));
    const tabIds = this.sessionsByWorkspace.get(workspaceId);
    if (!tabIds) return;
    tabIds.delete(tabId);
    if (tabIds.size === 0) {
      this.sessionsByWorkspace.delete(workspaceId);
    }
  }

  protected emit(event: string, args: unknown): void {
    for (const cb of this.listeners.get(event) ?? []) {
      cb(args);
    }
  }

  protected abstract subscribeWorkspace(workspaceId: string, channel: AgentChannel): void;
  protected abstract syncSessions(
    workspaceId: string,
    channel: AgentChannel,
    held: ReadonlySet<string>,
  ): Promise<void>;
}
