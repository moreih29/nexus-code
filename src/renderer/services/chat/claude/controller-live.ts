import { relayedText, relayHeader } from "../../../../shared/chat/relay";
import { commandTyped, listedCommands } from "../app-commands";
import { nextId, type SendOptions } from "../controller/support";
import { emptyModel, type ImageBlock } from "../model";
import { wantPlanUsage } from "../plan-usage";
import type { ChatTabState } from "../store";
import { ChatNotSentError, isChatWriteRejected, type QueuedMessage } from "../transport/queue";
import { ChatControllerSession } from "./controller-session";

import {
  CONTROL_TIMEOUT_MS,
  PANEL_REQUESTS,
  type PanelPart,
  TITLE_FROM_CHARS,
  userMessageOf,
} from "./controller-support";
import { joinHistory } from "./history";

export abstract class ChatControllerLive extends ChatControllerSession {
  protected stateWithoutProgram(): ChatTabState | undefined {
    const pages = this.transcriptPages;
    const source = this.transcriptSource;
    if (!pages && this.opening) return undefined;
    this.holdUnread();
    if (source && pages) {
      this.fullTranscript = undefined;
      this.transcriptSource = {
        ...source,
        appended: joinHistory(source.appended ?? null, this.model),
      };
      pages.expireCursor();
    } else {
      const earlierHistoryUnknown = this.earlierHistoryUnknown;
      this.resetTranscript(this.state.truncated);
      this.earlierHistoryUnknown = earlierHistoryUnknown;
    }
    const { state } = this;
    return {
      ...state,
      history: joinHistory(state.history, state.model),
      historyPage: pages ? { hasEarlier: pages.hasEarlier, loading: false } : undefined,
      model: emptyModel(),
    };
  }

  async readHeldNow(): Promise<void> {
    if (this.supports("background_tasks")) {
      const result = await this.request("background_tasks", {}).catch(() => undefined);
      if (result && result.backgrounded !== false) return;
    }
    await this.interrupt();
  }

  async withdraw(sentUuid: string): Promise<boolean> {
    const result = await this.request("cancel_async_message", { message_uuid: sentUuid });
    return result.cancelled === true;
  }

  protected async sendMessage(
    text: string,
    images: ImageBlock[],
    options: SendOptions,
  ): Promise<undefined> {
    const { from, id, now, localSubmission } = options;
    if (!(await this.ensureRunning())) throw new ChatNotSentError(this.notRunning());
    await this.initializing;
    await this.settleRestart();
    await this.refreshFreshInstructions();
    this.checkSendable(options);
    const started = this.earlierHistoryUnknown || this.hasSaid();
    const first = !this.titled && !started ? text.trim() : "";
    if (first) {
      this.titled = true;
      this.hooks.onFirstMessage?.(first);
    }
    const command = from !== undefined && this.isOwnCommand(text);
    const message = userMessageOf(
      from && !command ? relayedText(from, text) : text,
      images,
      now,
      id,
      from && command ? relayHeader(from) : undefined,
    );
    if (from) this.hooks.onRelayed?.({ id: String(message.uuid), from, at: Date.now() });
    this.writingUserMessage += 1;
    try {
      await this.write(message);
      this.freshPromptSent = true;
      this.flushNow();
    } catch (error) {
      if (!localSubmission || isChatWriteRejected(error) || this.disposed) throw error;
      const uuid = String(message.uuid);
      this.keepUnconfirmed({ id: uuid, text, images }, error, () => this.sawQueuedMessage(uuid));
      return;
    } finally {
      this.writingUserMessage -= 1;
    }
    if (id) this.hooks.onPeerWritten?.(id);
    if (first && !this.named && !this.ownName) void this.nameSession(first);
  }

  private isOwnCommand(text: string): boolean {
    const { init, slashCommands } = this.model;
    return commandTyped(listedCommands(init?.commands ?? slashCommands ?? []), text) !== null;
  }

  protected async nameSession(text: string): Promise<void> {
    const result = await this.request("generate_session_title", {
      description: text.slice(0, TITLE_FROM_CHARS),
      persist: true,
    }).catch(() => undefined);
    const title = typeof result?.title === "string" ? result.title.trim() : "";
    if (title) this.hooks.onTitle?.(title);
  }

  protected async deliver(item: QueuedMessage): Promise<undefined> {
    const { from, id } = item;
    await this.sendMessage(item.text, item.images, { from, id, queued: item });
  }

  protected canSendQueued(item: QueuedMessage): boolean {
    return !this.model.running || item.afterTool !== undefined;
  }

  protected sawQueuedMessage(id: string): boolean {
    return this.state.model.items.some(
      (item) => item.kind === "user" && (item.sentUuid === id || item.uuid === id),
    );
  }

  async interrupt(): Promise<unknown> {
    const requestId = nextId();
    try {
      return await this.request("interrupt", {}, CONTROL_TIMEOUT_MS, requestId);
    } catch (error) {
      this.flushNow();
      this.clearInterrupt(requestId);
      throw error;
    }
  }

  setPermissionMode(mode: string): Promise<unknown> {
    this.modePicks += 1;
    return this.shownAtOnce("permissionMode", mode, () =>
      this.request("set_permission_mode", { mode }),
    );
  }

  protected requestModel(model: string): Promise<Record<string, unknown>> {
    const selected = model === "default" ? (this.claudeProfileDefaultModel ?? model) : model;
    return this.request("set_model", { model: selected });
  }

  setModel(model: string): Promise<unknown> {
    return this.shownAtOnce("model", model, () => this.requestModel(model)).then((answer) => {
      this.chosenModel = model;
      this.hooks.onChosen?.({ model });
      return answer;
    });
  }

  setEffort(level: string): Promise<unknown> {
    return this.shownAtOnce("effort", level, () =>
      this.request("apply_flag_settings", { settings: { effortLevel: level } }),
    ).then((answer) => {
      this.flags = { ...this.flags, effortLevel: level };
      this.hooks.onChosen?.({ effort: level });
      return answer;
    });
  }

  protected shownAtOnce(
    key: "permissionMode" | "model" | "effort",
    value: string,
    send: () => Promise<Record<string, unknown>>,
  ): Promise<unknown> {
    const before = this.state.model[key];
    this.update((prev) => ({ ...prev, model: { ...prev.model, [key]: value } }));
    return send().catch((err: unknown) => {
      if (this.state.model[key] === value) {
        this.update((prev) => ({ ...prev, model: { ...prev.model, [key]: before } }));
      }
      throw err;
    });
  }

  stopTask(taskId: string): Promise<unknown> {
    return this.request("stop_task", { task_id: taskId });
  }

  refreshPanel(parts: readonly PanelPart[]): void {
    if (!this.lineCanAsk()) return;
    for (const part of parts) {
      if (part === "context") {
        this.refreshContext();
        continue;
      }
      if (part === "usage") {
        void this.initializing
          .catch(() => {})
          .then(() => wantPlanUsage(this.usageKey(), { force: true }));
        continue;
      }
      const subtype = PANEL_REQUESTS[part];
      if (!this.supports(subtype)) continue;
      void this.initializing.catch(() => {}).then(() => this.askPanel(part, subtype));
    }
  }
}
