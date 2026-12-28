import { TextDecoder } from "node:util";
import type { AgentChannel, ChannelLifecycleEvent } from "../../infra/agent/channel";
import { AgentPtyHostBase } from "./agent-host-base";
import {
  log,
  parseAgentDataPayload,
  parseAgentExitPayload,
  sessionKey,
} from "./agent-host-support";

export abstract class AgentPtyHostEvents extends AgentPtyHostBase {
  protected subscribeWorkspace(workspaceId: string, channel: AgentChannel): void {
    const existing = this.subscriptions.get(workspaceId);
    if (existing?.channel === channel) {
      return;
    }
    if (existing) {
      for (const dispose of existing.disposers) dispose();
    }

    const offData = channel.on("pty.data", (payload) => this.handleData(payload));
    const offExit = channel.on("pty.exit", (payload) => this.handleExit(payload));
    const offClaudeHook = channel.on("claude.hook", (payload) => {
      const claimed = (payload as { workspaceId?: unknown } | null)?.workspaceId;
      if (claimed !== workspaceId) {
        log.warn(
          `Dropped claude.hook for workspace ${String(claimed)} from ${workspaceId}'s agent`,
        );
        return;
      }
      this.emit("claude.hook", payload);
    });
    const offClaudeHookGone = channel.on("claude.hookGone", (payload) => {
      const claimed = (payload as { workspaceId?: unknown } | null)?.workspaceId;
      if (claimed !== workspaceId) {
        log.warn(
          `Dropped claude.hookGone for workspace ${String(claimed)} from ${workspaceId}'s agent`,
        );
        return;
      }
      this.emit("claude.hookGone", payload);
    });
    const offCliRequest = channel.on("cli.request", (payload) => {
      const claimed = (payload as { workspaceId?: unknown } | null)?.workspaceId;
      if (claimed !== workspaceId) {
        log.warn(
          `Dropped cli.request for workspace ${String(claimed)} from ${workspaceId}'s agent`,
        );
        return;
      }
      this.emit("cli.request", payload);
    });
    const offCliCancel = channel.on("cli.cancel", (payload) => {
      const claimed = (payload as { workspaceId?: unknown } | null)?.workspaceId;
      if (claimed !== workspaceId) {
        log.warn(`Dropped cli.cancel for workspace ${String(claimed)} from ${workspaceId}'s agent`);
        return;
      }
      this.emit("cli.cancel", payload);
    });
    const offLifecycle = channel.onLifecycle((event) => {
      this.handleLifecycle(workspaceId, event);
    });
    this.subscriptions.set(workspaceId, {
      channel,
      disposers: [
        offData,
        offExit,
        offClaudeHook,
        offClaudeHookGone,
        offCliRequest,
        offCliCancel,
        offLifecycle,
      ],
    });
  }

  protected handleData(payload: unknown): void {
    const parsed = parseAgentDataPayload(payload);
    if (!parsed) return;

    const session = this.sessions.get(sessionKey(parsed.workspaceId, parsed.tabId));
    if (!session) return;

    const chunk = session.decoder.decode(Buffer.from(parsed.chunk, "base64"), { stream: true });
    if (chunk.length > 0 || parsed.replay?.replayEnd) {
      this.emit("data", {
        workspaceId: parsed.workspaceId,
        tabId: parsed.tabId,
        chunk,
        ...parsed.replay,
      });
    }
  }

  protected handleExit(payload: unknown): void {
    const parsed = parseAgentExitPayload(payload);
    if (!parsed) return;
    const key = sessionKey(parsed.workspaceId, parsed.tabId);
    this.settleUnwanted(parsed.workspaceId, parsed.tabId);
    const waiter = this.exitWaiters.get(key);
    if (waiter) {
      waiter();
      if (this.spawning.has(key) && !this.sessions.has(key)) return;
    }
    this.emitExit(parsed.workspaceId, parsed.tabId, parsed.code);
  }

  protected handleLifecycle(workspaceId: string, event: ChannelLifecycleEvent): void {
    if (event.type === "degraded") {
      this.emit("degraded", { workspaceId });
      return;
    }

    if (event.type === "degraded-recovered") {
      this.emit("degraded-recovered", { workspaceId });
      return;
    }

    if (event.type === "reconnecting") {
      if (event.hadEpoch) {
        const tabIds = Array.from(this.sessionsByWorkspace.get(workspaceId) ?? []);
        if (tabIds.length > 0) {
          this.heldWorkspaces.add(workspaceId);
          for (const tabId of tabIds) {
            this.emit("held", { workspaceId, tabId });
          }
        }
      } else {
        const tabIds = Array.from(this.sessionsByWorkspace.get(workspaceId) ?? []);
        for (const tabId of tabIds) {
          this.emitExit(workspaceId, tabId, null);
        }
      }
      return;
    }

    if (event.type === "ready") {
      const held = this.heldWorkspaces.has(workspaceId)
        ? this.liveTabIds(workspaceId)
        : new Set<string>();
      this.heldWorkspaces.delete(workspaceId);
      const subscription = this.subscriptions.get(workspaceId);
      if (subscription) {
        void this.syncSessions(workspaceId, subscription.channel, held);
      }
      return;
    }

    if (event.type === "held-then-expired") {
      if (this.heldWorkspaces.has(workspaceId)) {
        this.heldWorkspaces.delete(workspaceId);
        const tabIds = Array.from(this.sessionsByWorkspace.get(workspaceId) ?? []);
        for (const tabId of tabIds) {
          this.emit("expired", { workspaceId, tabId });
          this.emitExit(workspaceId, tabId, null);
        }
      }
      this.emit("held-then-expired", { workspaceId });
      const sub = this.subscriptions.get(workspaceId);
      if (sub) {
        for (const dispose of sub.disposers) dispose();
        this.subscriptions.delete(workspaceId);
      }
      return;
    }

    if (event.type === "failure" || event.type === "exit") {
      const subscription = this.subscriptions.get(workspaceId);
      if (subscription) {
        for (const dispose of subscription.disposers) dispose();
        this.subscriptions.delete(workspaceId);
      }

      if (this.heldWorkspaces.has(workspaceId)) {
        return;
      }

      for (const tabId of this.liveTabIds(workspaceId)) {
        this.endSession(workspaceId, tabId);
      }
    }
  }

  protected async syncSessions(
    workspaceId: string,
    channel: AgentChannel,
    held: ReadonlySet<string>,
  ): Promise<void> {
    let aliveTabs: Set<string>;
    try {
      const result = await channel.call<{
        sessions: Array<{ workspaceId: string; tabId: string }>;
      }>("session.list", { workspaceId });
      aliveTabs = new Set(
        (result.sessions ?? []).filter((s) => s.workspaceId === workspaceId).map((s) => s.tabId),
      );
    } catch (err) {
      const message = (err as Error).message;
      if (held.size === 0) {
        log.warn(
          `session.list failed for workspace ${workspaceId}; sessions no tab wants are killed once it answers: ${message}`,
        );
        return;
      }
      if (this.heldWorkspaces.has(workspaceId)) {
        log.warn(
          `session.list failed for workspace ${workspaceId} after reattach; tabs held again: ${message}`,
        );
        return;
      }
      log.warn(
        `session.list failed for workspace ${workspaceId} after reattach; ending held sessions: ${message}`,
      );
      for (const tabId of held) {
        if (!this.sessions.has(sessionKey(workspaceId, tabId))) continue;
        this.emit("expired", { workspaceId, tabId });
        this.emitExit(workspaceId, tabId, null);
      }
      return;
    }

    this.restoreHeldSessions(workspaceId, channel, held, aliveTabs);
    this.killUnwantedSessions(workspaceId, channel, aliveTabs);
  }

  protected restoreHeldSessions(
    workspaceId: string,
    channel: AgentChannel,
    heldTabIds: ReadonlySet<string>,
    aliveTabs: ReadonlySet<string>,
  ): void {
    for (const tabId of heldTabIds) {
      const key = sessionKey(workspaceId, tabId);
      if (!this.sessions.has(key)) continue;
      if (this.spawning.has(key)) {
        this.emit("restored", { workspaceId, tabId, withReplay: false });
        continue;
      }
      if (aliveTabs.has(tabId)) {
        this.emit("data", { workspaceId, tabId, chunk: "\x1bc" });
        this.emit("restored", { workspaceId, tabId, withReplay: true });
        const session = this.sessions.get(key);
        if (session) {
          session.decoder = new TextDecoder("utf-8");
        }
        channel
          .call("pty.replay", { workspaceId, tabId })
          .then(() => this.emit("replayed", { workspaceId, tabId }))
          .catch((err) => {
            log.warn(`pty.replay failed for ${workspaceId}:${tabId}: ${(err as Error).message}`);
          });
      } else {
        this.emit("data", { workspaceId, tabId, chunk: "\x1bc" });
        this.emit("restored", { workspaceId, tabId, withReplay: false });
        this.emitExit(workspaceId, tabId, null);
      }
    }
  }

  protected killUnwantedSessions(
    workspaceId: string,
    channel: AgentChannel,
    aliveTabs: ReadonlySet<string>,
  ): void {
    for (const tabId of Array.from(this.unwanted.get(workspaceId) ?? [])) {
      if (!aliveTabs.has(tabId)) this.settleUnwanted(workspaceId, tabId);
    }
    const known = this.options.knownTerminalTabs?.(workspaceId);
    for (const tabId of aliveTabs) {
      const key = sessionKey(workspaceId, tabId);
      if (this.sessions.has(key) || this.spawning.has(key)) continue;
      const tabless = known !== undefined && !known.has(tabId);
      if (!tabless && !this.isUnwanted(workspaceId, tabId)) continue;
      log.info(`killing ${workspaceId}:${tabId}, a session no tab wants`);
      this.markUnwanted(workspaceId, tabId);
      void this.runTabOp(key, () => this.killListedSession(workspaceId, tabId, channel));
    }
  }
}
