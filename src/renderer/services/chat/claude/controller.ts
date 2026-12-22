import { ControllerRegistry } from "../controller/registry";
import type { ChatLine, ChatModel } from "../model";
import { wantPlanUsage } from "../plan-usage";
import { ChatControllerPanel } from "./controller-panel";
import {
  type ChatTabHooks,
  type ChatTabTarget,
  GOAL_SYNC_MS,
  liveClaudeResult,
  liveExit,
  liveMainCall,
  startChat,
} from "./controller-support";
import { useClaudeModelCatalog } from "./model-catalog";
import { applyLines } from "./stream-model";

export {
  type ChatTabHooks,
  type ChatTabTarget,
  type ForkPoint,
  type PanelPart,
  profileArg,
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

  protected endsTurn(line: ChatLine): boolean {
    return liveClaudeResult(line);
  }

  protected applied(before: ChatModel, lines: readonly ChatLine[]): ChatModel {
    return applyLines(before, lines);
  }

  protected changed(before: ChatModel, model: ChatModel, lines: readonly ChatLine[]): void {
    if (!this.replacing && model.process === "exited" && lines.some(liveExit)) this.holdUnread();
    this.afterModel(before, model);
    if (lines.some(liveMainCall)) this.askContextBase();
  }

  protected inspectLine(line: ChatLine): void {
    if (line.replay) return;
    const message = line.message as Record<string, unknown> | undefined;
    if (line.dir !== "out" || !message) return;
    if (message.type === "control_response") {
      const response = message.response as Record<string, unknown> | undefined;
      const id = typeof response?.request_id === "string" ? response.request_id : "";
      const entry = this.takePending(id);
      if (!entry) return;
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
        if (!this.replacing) this.hooks.onRename?.(title);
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
      if (this.sessionId && !this.replacing) this.sandboxSessionId = crypto.randomUUID();
      const copied = this.forkProfile() !== undefined ? this.target.fork : undefined;
      this.sessionId = model.sessionId;
      this.target = { ...this.target, fork: undefined };
      if (copied && copied.at === undefined)
        this.hooks.onCopied?.(copied.sessionId, model.sessionId, this.copyReadAt);
      if (!this.replacing) {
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
  }

  protected released(): void {
    useClaudeModelCatalog.getState().forget(this.key);
    controllers.release(this);
  }
}

const controllers = new ControllerRegistry<ChatTabTarget, ChatTabHooks, ChatController>(
  (target, hooks) => new ChatController(target, hooks, { receiveAgentEvents: true }),
);

export function existingChatController(
  workspaceId: string,
  tabId: string,
): ChatController | undefined {
  return controllers.find(workspaceId, tabId);
}

export function chatController(target: ChatTabTarget, hooks?: ChatTabHooks): ChatController {
  return controllers.open(target, hooks);
}

export function refreshClaudeProfileConnection(profileId: string): void {
  controllers.profileConnectionChanged(profileId);
}

export function closeChatTab(workspaceId: string, tabId: string): void {
  controllers.close(workspaceId, tabId);
}
