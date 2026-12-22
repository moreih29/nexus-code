import { isPrintRunReader } from "../../../shared/chat/print-run-reader";
import { claudeTurnResult } from "../../../shared/claude/turn-result";
import { bugReportErrorCode } from "../../../shared/remote/bug-report";
import type { AgentChannel, ChannelLifecycleEvent } from "../../infra/agent/channel";
import { appErrors } from "../../infra/recent-errors";
import { forgetChatOutput, noteChatOutput, resourceWatch } from "../../infra/resource-log";
import { closeAgentPagesOf } from "../browser/agent-pages";
import { ChatHostLaunch } from "./host-launch";
import {
  chatExitLine,
  log,
  type Subscription,
  WORKSPACE_CHAT_CLOSE_MS,
  type WorkspaceChatClose,
} from "./host-support";
import {
  type ClaudeInstructionHook,
  claudeInstructionLaunchState,
  claudeInstructionUpdate,
  instructionSessionId,
} from "./instructions";
import { CLAUDE_TAB_PROMPT } from "./launch";
import { WorkingChats } from "./working-chats";

export {
  AgentProfileSelectionError,
  ATTACH_ROOM_BYTES,
  ATTACH_UNUSED_MS,
  type AttachCleanups,
  type ChatHostOptions,
  type ChatWorkspaceManager,
  type StartResult,
} from "./host-support";

export class ChatHost extends ChatHostLaunch {
  readonly working = new WorkingChats();

  protected async closeTab(
    workspaceId: string,
    tabId: string,
    removal?: WorkspaceChatClose,
  ): Promise<unknown> {
    const key = `${workspaceId}:${tabId}`;
    if (isPrintRunReader(tabId)) this.printRunReaders.delete(tabId);
    else this.closePrintRunReaders(workspaceId, tabId);
    const intent = this.tabIntents.get(key);
    const previous = this.closingTabs.get(key);
    if (previous && !intent && !removal) return previous;
    this.tabIntents.delete(key);
    this.claudeInstructions.delete(key);
    this.codexProfiles.delete(key);
    this.claudeInstructionUpdates.delete(key);
    const close = async () => {
      await this.removePromptFile(key);
      if (removal?.channel === null) return;
      if (previous) {
        if (!intent) return previous;
        await previous.catch(() => undefined);
      }
      if (intent) await Promise.allSettled(intent.starts);
      const params = {
        workspaceId,
        tabId,
        ...(intent ? { tabGeneration: intent.generation } : {}),
      };
      if (removal) {
        const timeoutMs = removal.deadline - Date.now();
        if (timeoutMs <= 0) return removal.expired;
        return removal.channel.call("chat.close", params, { timeoutMs });
      }
      const channel = isPrintRunReader(tabId)
        ? ((await this.options.workspaceManager.peekAgentChannel?.(workspaceId)) ?? null)
        : await this.options.workspaceManager.tryGetAgentChannel(workspaceId);
      if (!channel) return undefined;
      const kept = (await this.askAttachRoot(channel)) !== null;
      return channel.call("chat.close", { ...params, ...(kept ? { keepAttachments: true } : {}) });
    };
    if (!isPrintRunReader(tabId)) {
      log.info(`a chat tab was closed (tab=${key})`);
      closeAgentPagesOf(workspaceId, tabId);
    }
    const run = (async () => {
      try {
        return await (removal ? Promise.race([close(), removal.expired]) : close());
      } finally {
        this.subscriptions.get(workspaceId)?.processes.delete(tabId);
        this.working.stopped(workspaceId, tabId);
        if (!isPrintRunReader(tabId)) this.options.onProgramExit?.(workspaceId, tabId);
      }
    })();
    this.closingTabs.set(key, run);
    try {
      return await run;
    } finally {
      if (this.closingTabs.get(key) === run) this.closingTabs.delete(key);
    }
  }

  async send(
    workspaceId: string,
    tabId: string,
    message: Record<string, unknown>,
    layer: { profileId?: string; instructions?: string } = {},
  ): Promise<void> {
    if (isPrintRunReader(tabId)) {
      await this.sendToPrintRunReader(workspaceId, tabId, message);
      return;
    }
    const channel = await this.channelFor(workspaceId);
    if (message.type === "user" && layer.instructions !== undefined) {
      this.claudeInstructions.set(`${workspaceId}:${tabId}`, layer);
    }
    const turn = message.method === "turn/start";
    const threadId = (message.params as { threadId?: unknown } | undefined)?.threadId;
    const note = turn
      ? await this.options.agentContext?.(workspaceId, tabId, instructionSessionId(threadId))
      : undefined;
    const instructions =
      turn && this.options.instructions
        ? this.options.instructions(
            workspaceId,
            this.instructionProfile("codex", layer.profileId),
            layer.instructions,
          )
        : undefined;
    await channel.call("chat.send", {
      workspaceId,
      tabId,
      message,
      ...(turn
        ? {
            codexContext: {
              files: CLAUDE_TAB_PROMPT,
              cli: note,
              ...(instructions ? { instructions } : {}),
            },
          }
        : {}),
    });
  }

  claudeHookInstructions(
    workspaceId: string,
    tabId: string,
    launch: string,
    hook: ClaudeInstructionHook,
  ): string {
    const launchState = claudeInstructionLaunchState(launch);
    if (!launchState) return "";
    const key = `${workspaceId}:${tabId}`;
    const saved = this.options.savedClaudeInstructions?.(workspaceId, tabId);
    const layer = this.claudeInstructions.get(key) ?? saved;
    if (!layer || !this.options.instructions) return "";

    const sessionId = instructionSessionId(hook.sessionId);
    const stored = sessionId
      ? this.options.claudeInstructionDigests?.get(workspaceId, sessionId)
      : undefined;
    const prior = this.claudeInstructionUpdates.get(key);
    const previous =
      prior?.launch === launch && prior.sessionId === sessionId ? prior.digest : stored;
    const remember = (digest: string | null) => {
      this.claudeInstructionUpdates.set(key, { launch, sessionId, digest });
      if (!sessionId || digest === stored) return;
      try {
        this.options.claudeInstructionDigests?.save(workspaceId, sessionId, digest);
      } catch (error) {
        log.warn(`Could not save Claude's instruction digest: ${(error as Error).message}`);
      }
    };

    if (hook.phase === "start") {
      const fork = launchState.fork;
      if (sessionId && fork && sessionId !== fork.sessionId && previous === undefined)
        remember(fork.digest);
      return "";
    }
    const restoring = hook.phase === "restore";
    const profile = this.instructionProfile("claude", layer.profileId);
    const session = saved?.instructions ?? layer.instructions;
    const text = this.options.instructions(workspaceId, profile, session);
    const update = claudeInstructionUpdate(launchState.systemDigest, previous, text, restoring);
    if (!update) return "";
    remember(update.digest);
    return update.text;
  }

  async closeWorkspace(workspaceId: string, channel: AgentChannel | null): Promise<void> {
    const subscription = this.subscriptions.get(workspaceId);
    const tabIds = new Set(this.options.knownChatTabs?.(workspaceId));
    for (const tabId of subscription?.processes.keys() ?? []) tabIds.add(tabId);
    const prefix = `${workspaceId}:`;
    for (const keys of [this.tabIntents.keys(), this.closingTabs.keys()]) {
      for (const key of keys) {
        if (key.startsWith(prefix)) tabIds.add(key.slice(prefix.length));
      }
    }
    this.workspaces.delete(workspaceId);
    subscription?.dispose();
    this.subscriptions.delete(workspaceId);
    this.working.forgetWorkspace(workspaceId);
    const host = this.options.workspaceManager.attachHost?.(workspaceId) ?? null;
    const deadline = Date.now() + WORKSPACE_CHAT_CLOSE_MS;
    if (tabIds.size > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("chat.close timed out")),
          WORKSPACE_CHAT_CLOSE_MS,
        );
      });
      const removal = { channel, deadline, expired };
      const results = await Promise.allSettled(
        Array.from(tabIds, (tabId) => this.closeTab(workspaceId, tabId, removal)),
      ).finally(() => clearTimeout(timer));
      for (const result of results) {
        if (result.status === "rejected")
          log.warn(
            `could not close a chat in removed workspace ${workspaceId}: ${String(result.reason)}`,
          );
      }
    }
    await this.removeWorkspaceAttachments(workspaceId, channel, host, deadline);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [readerTabId, reader] of this.printRunReaders) {
      const channel = this.subscriptions.get(reader.workspaceId)?.channel;
      void channel
        ?.call("chat.close", { workspaceId: reader.workspaceId, tabId: readerTabId })
        .catch(() => {});
    }
    this.printRunReaders.clear();
    this.oauth.dispose();
    this.disposeProviderReady();
    for (const subscription of this.subscriptions.values()) subscription.dispose();
    this.subscriptions.clear();
    this.workspaces.clear();
    this.tabIntents.clear();
  }

  protected acceptProcessEvent(event: string, payload: Record<string, unknown>): boolean {
    const { workspaceId, tabId, replay } = payload;
    if (typeof workspaceId !== "string" || typeof tabId !== "string") return true;
    const processes = this.subscriptions.get(workspaceId)?.processes;
    if (!processes) return true;
    const current = processes.get(tabId);
    const message = payload.message as { event?: unknown; processGeneration?: unknown } | undefined;
    if (event === "line" && payload.dir === "sys" && message?.event === "start") {
      const startSeq = typeof payload.seq === "number" ? payload.seq : 0;
      if (typeof message.processGeneration === "string") {
        if (!replay || !current || startSeq > current.startSeq) {
          processes.set(tabId, { generation: message.processGeneration, startSeq });
        }
      } else if (!replay) {
        processes.delete(tabId);
      }
      return true;
    }
    return (
      replay === true ||
      typeof payload.processGeneration !== "string" ||
      !current ||
      current.generation === payload.processGeneration
    );
  }

  private logExit(workspaceId: string, tabId: string, payload: Record<string, unknown>): void {
    const line = chatExitLine(
      `${workspaceId}:${tabId}`,
      payload,
      resourceWatch.lastTreeMb(workspaceId, tabId),
    );
    if (!line.abnormal) {
      log.info(line.text);
      return;
    }
    log.warn(line.text);
    const code = bugReportErrorCode("chat_exit", line.exit);
    if (code) appErrors.record("agent", code);
  }

  protected noteForStatus(event: string, payload: Record<string, unknown>): void {
    const workspaceId = payload.workspaceId as string;
    const tabId = typeof payload.tabId === "string" ? payload.tabId : null;
    if (!tabId) return;
    if (isPrintRunReader(tabId)) {
      if (event === "exit") {
        this.printRunReaders.delete(tabId);
        this.tabIntents.delete(`${workspaceId}:${tabId}`);
      }
      return;
    }
    if (event === "exit") {
      this.working.stopped(workspaceId, tabId);
      const key = `${workspaceId}:${tabId}`;
      if (!this.promptStarting.has(key)) void this.removePromptFile(key);
      forgetChatOutput(workspaceId, tabId);
      if (payload.replay !== true) this.logExit(workspaceId, tabId, payload);
      this.options.onProgramExit?.(workspaceId, tabId);
      return;
    }
    if (payload.dir === "sys" && (payload.message as { event?: unknown })?.event === "start")
      this.working.stopped(workspaceId, tabId);
    if (payload.dir !== "out") return;
    if (payload.replay !== true) noteChatOutput(workspaceId, tabId);
    const message = payload.message as Record<string, unknown> | null | undefined;
    if (message) this.working.heard(workspaceId, tabId, message);
    if (
      message?.type === "system" &&
      (message.subtype === "task_started" || message.subtype === "task_notification")
    ) {
      this.options.onTaskEvent?.(workspaceId, tabId, message);
      return;
    }
    if (payload.replay === true || message?.type !== "result") return;
    this.options.onTurnResult?.(workspaceId, tabId, claudeTurnResult(message));
  }

  protected subscribe(workspaceId: string, channel: AgentChannel): void {
    const existing = this.subscriptions.get(workspaceId);
    if (existing?.channel === channel || this.disposed) return;
    existing?.dispose();

    const relay = (event: string) => (payload: unknown) => {
      const claimed = (payload as { workspaceId?: unknown } | null)?.workspaceId;
      if (claimed !== workspaceId) {
        log.warn(
          `Dropped chat.${event} for workspace ${String(claimed)} from ${workspaceId}'s agent`,
        );
        return;
      }
      const frame = payload as Record<string, unknown>;
      if (!this.acceptProcessEvent(event, frame)) return;
      this.options.broadcast(event, payload);
      this.noteForStatus(event, frame);
    };
    const offLine = channel.on("chat.line", relay("line"));
    const offExit = channel.on("chat.exit", relay("exit"));
    const subscription: Subscription = {
      channel,
      revision: 0,
      processes: new Map(),
      dispose: () => {
        offLine();
        offExit();
        offLifecycle();
      },
    };
    const offLifecycle = channel.onLifecycle((event) =>
      this.handleLifecycle(workspaceId, subscription, event),
    );
    this.subscriptions.set(workspaceId, subscription);
    void this.prunePrintRunReaders(workspaceId, channel);
  }

  protected handleLifecycle(
    workspaceId: string,
    subscription: Subscription,
    event: ChannelLifecycleEvent,
  ): void {
    switch (event.type) {
      case "reconnecting":
        subscription.revision += 1;
        if (this.options.workspaceManager.isLocal?.(workspaceId)) subscription.processes.clear();
        this.options.broadcast("held", { workspaceId });
        return;
      case "ready":
        if (this.options.workspaceManager.isLocal?.(workspaceId)) {
          void this.resyncAfterHooks(workspaceId, subscription);
          return;
        }
        this.options.broadcast("resync", { workspaceId });
        return;
      case "held-then-expired":
        this.options.broadcast("resync", { workspaceId });
        return;
      case "failure":
      case "exit":
        this.subscriptions.get(workspaceId)?.dispose();
        this.subscriptions.delete(workspaceId);
        this.working.forgetWorkspace(workspaceId);
        this.options.broadcast("held", { workspaceId });
        return;
      default:
        return;
    }
  }

  protected async resyncAfterHooks(workspaceId: string, subscription: Subscription): Promise<void> {
    const { revision, channel } = subscription;
    try {
      await this.options.workspaceManager.getSpawnHookInfo(workspaceId, channel);
      if (
        this.subscriptions.get(workspaceId) === subscription &&
        revision === subscription.revision
      ) {
        this.options.broadcast("resync", { workspaceId });
      }
    } catch (error) {
      log.warn(`chat reconnect failed for ${workspaceId}: ${(error as Error).message}`);
    }
  }
}
