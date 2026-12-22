import { ipcCallResult } from "../../../ipc/client";
import { registerWorkspaceCleanup } from "../../../state/workspace-cleanup";
import type { ChatLine, ChatModel } from "../model";
import { wantPlanUsage } from "../plan-usage";
import { chatKey, useChatStore } from "../store";
import { clearObservedQueued } from "../transport/queue";
import { ChatControllerPanel } from "./controller-panel";
import {
  type ChatTabHooks,
  type ChatTabTarget,
  GOAL_SYNC_MS,
  liveClaudeResult,
  liveExit,
  liveMainCall,
  phaseAfter,
  startChat,
} from "./controller-support";
import { useClaudeModelCatalog } from "./model-catalog";
import { applyLines } from "./stream-model";

export {
  type ChatTabHooks,
  type ChatTabTarget,
  type ForkPoint,
  type PanelPart,
  type PermissionAnswer,
  profileArg,
  type RewindPreview,
  signInPageOf,
  userMessageOf,
} from "./controller-support";

export class ChatController extends ChatControllerPanel {
  static async probePlanUsage(target: Pick<ChatTabTarget, "workspaceId" | "cwd" | "profileId">) {
    const tabId = crypto.randomUUID();
    const controller = new ChatController({ ...target, tabId }, {}, { receiveAgentEvents: true });
    try {
      const result = await startChat({ ...target, tabId, usageOnly: true });
      if (!result.ok) throw new Error(result.message);
      controller.update((prev) => ({ ...prev, version: result.version }));
      if (!controller.supports("get_usage")) throw new Error("get_usage needs a newer Claude Code");
      await controller.request("initialize", { hooks: null });
      return await controller.readPlanUsage();
    } finally {
      await controller.close();
    }
  }

  protected async refreshFreshInstructions(): Promise<void> {
    const { running, items } = this.state.model;
    if (
      this.launchInstructions === undefined ||
      this.freshPromptSent ||
      running ||
      items.some((item) => item.kind === "assistant")
    )
      return;
    const session = this.hooks.instructions?.(this.sessionId) ?? "";
    const latest = this.hooks.mergedInstructions?.(this.target.profileId, session);
    if (latest === this.launchInstructions) return;
    await this.changeSession(async () => {
      await this.startChangedSession(this.startArgs());
      await this.initializing;
    });
  }

  protected async ensureRunning(): Promise<boolean> {
    if (this.disposed || this.changingSession) return false;
    if (this.opening) {
      await this.opening;
      if (this.state.phase === "failed") return false;
    }
    this.flushNow();
    const restart = this.connectionRestart.whenIdle();
    if (restart) return this.connectionRestart.wait(restart);
    if (this.startup.pending) return this.startup.pending;
    const { phase, model } = this.state;
    if (phase === "ready" && model.process === "running") return true;
    if (phase === "held" || phase === "not-found") return false;
    return this.start(this.startArgs());
  }

  receive(line: ChatLine): void {
    if (this.disposed) return;
    if (!line.replay) this.inspectLive(line);
    if (this.live.holds(line)) return;
    this.buffered.push(line);
    if (this.hooks.onTurnEnd && liveClaudeResult(line)) this.flushNow();
    else if (this.flushTimer === null) this.flushTimer = setTimeout(() => this.flushNow(), 16);
  }

  protected inspectLive(line: ChatLine): void {
    const message = line.message as Record<string, unknown> | undefined;
    if (line.dir !== "out" || !message) return;
    if (message.type === "control_response") {
      const response = message.response as Record<string, unknown> | undefined;
      const id = typeof response?.request_id === "string" ? response.request_id : "";
      const entry = this.pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      if (response?.subtype === "error") entry.reject(new Error(String(response.error ?? "error")));
      else entry.resolve((response?.response as Record<string, unknown>) ?? {});
    } else if (
      message.type === "result" ||
      (message.type === "system" && message.subtype === "compact_boundary")
    ) {
      this.refreshContext();
      if (message.type === "result") {
        this.contextBaseAsked = false;
        void wantPlanUsage(this.usageKey());
      }
      if (message.type === "result" && this.state.model.goal?.status === "active") {
        for (const ms of GOAL_SYNC_MS) setTimeout(() => void this.syncGoal(), ms);
      }
    } else if (message.type === "system" && message.subtype === "session_title_changed") {
      const title = typeof message.title === "string" ? message.title.trim() : "";
      if (title && title !== this.sessionName) {
        this.sessionName = title;
        this.titled = true;
        if (!this.changingSession) this.hooks.onRename?.(title);
      }
    } else if (message.type === "control_request") {
      const request = message.request as Record<string, unknown> | undefined;
      if (request?.subtype !== "can_use_tool" && typeof message.request_id === "string") {
        void this.write({
          type: "control_response",
          response: {
            subtype: "error",
            request_id: message.request_id,
            error: `Unsupported control request: ${String(request?.subtype)}`,
          },
        }).catch(() => {});
      }
    }
  }

  flushNow(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.buffered.length === 0) return;
    const lines = this.buffered;
    this.buffered = [];
    const before = this.state.model;
    const model = applyLines(before, lines);
    if (model === before) return;
    this.update((prev) => ({
      ...prev,
      model,
      phase: phaseAfter(prev.phase, model),
    }));
    if (!this.changingSession && model.process === "exited" && lines.some(liveExit))
      this.holdUnread();
    this.afterModel(before, model);
    if (lines.some(liveMainCall)) this.askContextBase();
    if (model.lastResult !== before.lastResult && lines.some(liveClaudeResult))
      this.hooks.onTurnEnd?.(model);
  }

  protected afterModel(before: ChatModel, model: ChatModel): void {
    if (before.init !== model.init) {
      const catalog = useClaudeModelCatalog.getState();
      if (model.init?.models.length) {
        catalog.remember({
          tabKey: this.key,
          profileKey: this.modelCatalogKey,
          models: model.init.models,
        });
      } else {
        catalog.forget(this.key);
      }
    }
    if (before.goal !== model.goal) this.liveGoalChanged = true;
    if (model.permissionMode) this.lastMode = model.permissionMode;
    if (model.sessionId && model.sessionId !== this.sessionId) {
      const name = this.pendingName ?? this.target.fork?.title ?? this.ownName;
      if (this.sessionId && !this.changingSession) this.sandboxSessionId = crypto.randomUUID();
      const copied = this.forkProfile() !== undefined ? this.target.fork : undefined;
      this.sessionId = model.sessionId;
      this.target = { ...this.target, fork: undefined };
      if (copied && copied.at === undefined)
        this.hooks.onCopied?.(copied.sessionId, model.sessionId, this.copyReadAt);
      if (!this.changingSession) {
        this.hooks.onSession?.(model.sessionId);
        if (name) void this.renameSession(name).catch(() => {});
      }
    }
    if ((model.clears ?? 0) !== (before.clears ?? 0)) {
      this.sandboxSessionId = crypto.randomUUID();
      this.resetTranscript();
      this.update((prev) =>
        prev.history || prev.card ? { ...prev, history: null, card: undefined } : prev,
      );
    }
    if (
      model.items !== before.items &&
      this.state.queue.some((item) => item.status === "unconfirmed")
    )
      this.update((prev) => clearObservedQueued(prev, (id) => this.sawQueuedMessage(id)));
    if (before.running && !model.running) this.sendNextQueued();
    if (model.process === "exited" && before.process !== "exited") {
      this.rejectPending("the program exited");
      this.mcpEmptyAsks = 0;
      this.contextBaseAsked = false;
    }
  }

  protected rejectPending(reason: string): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  async close(): Promise<void> {
    const { workspaceId, tabId } = this.target;
    this.dispose();
    await ipcCallResult("chat", "close", { workspaceId, tabId }).catch(() => {});
  }

  dispose(): void {
    if (this.disposed) return;
    this.rejectPending("the tab closed");
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.disposed = true;
    this.connectionRestart.dispose();
    this.resyncRetry.stop();
    this.removeReceiver?.();
    this.leavePlanUsage();
    useClaudeModelCatalog.getState().forget(this.key);
    useChatStore.getState().remove(this.key);
    controllers.delete(this.key);
  }
}

const controllers = new Map<string, ChatController>();

registerWorkspaceCleanup((workspaceId) => {
  const prefix = `${workspaceId}:`;
  for (const [key, controller] of controllers) {
    if (key.startsWith(prefix)) controller.dispose();
  }
});

export function existingChatController(
  workspaceId: string,
  tabId: string,
): ChatController | undefined {
  return controllers.get(chatKey(workspaceId, tabId));
}

export function chatController(target: ChatTabTarget, hooks?: ChatTabHooks): ChatController {
  const key = chatKey(target.workspaceId, target.tabId);
  let controller = controllers.get(key);
  if (!controller) {
    controller = new ChatController(target, hooks, { receiveAgentEvents: true });
    controllers.set(key, controller);
  } else if (hooks) {
    controller.setHooks(hooks);
  }
  return controller;
}

export function findChatController(workspaceId: string, tabId: string): ChatController | undefined {
  return controllers.get(chatKey(workspaceId, tabId));
}

export function refreshClaudeProfileConnection(profileId: string): void {
  for (const controller of controllers.values()) controller.profileConnectionChanged(profileId);
}

export function closeChatTab(workspaceId: string, tabId: string): void {
  const controller = controllers.get(chatKey(workspaceId, tabId));
  if (controller) {
    void controller.close();
    return;
  }
  void ipcCallResult("chat", "close", { workspaceId, tabId }).catch(() => {});
}
