import { type RelaySender, relayedText } from "../../../../shared/chat/relay";
import { whyNotRunning } from "../conversation-gone";
import { emptyModel, type ImageBlock } from "../model";
import { wantPlanUsage } from "../plan-usage";
import {
  editQueuedIn,
  heldTab,
  holdUnread,
  type ReplayResult,
  removeQueuedIn,
  replayTab,
} from "../tab-core";
import {
  ChatNotSentError,
  dispatchQueuedMessage,
  isChatWriteRejected,
  type QueuedMessage,
  unconfirmedMessage,
} from "../transport/queue";
import { ChatControllerSession } from "./controller-session";

import {
  CLAUDE_NOT_RUNNING,
  CONTROL_TIMEOUT_MS,
  nextRequestId,
  PANEL_REQUESTS,
  type PanelPart,
  TITLE_FROM_CHARS,
  userMessageOf,
} from "./controller-support";
import { joinHistory } from "./history";

export abstract class ChatControllerLive extends ChatControllerSession {
  protected replay(afterSeq?: number): Promise<ReplayResult> {
    return replayTab(
      {
        target: this.target,
        live: this.live,
        disposed: () => this.disposed,
        lastSeq: () => this.state.model.lastSeq,
        flushNow: () => this.flushNow(),
        keep: (lines) => this.buffered.push(...lines),
      },
      afterSeq,
    );
  }

  async resync(): Promise<void> {
    this.flushNow();
    const source = this.transcriptSource;
    let replay: ReplayResult;
    try {
      replay = await this.replay(this.state.model.lastSeq);
    } catch {
      this.resyncRetry.failed();
      return;
    }
    this.resyncRetry.settled();
    if (this.disposed || this.changingSession || this.transcriptSource !== source) return;
    if (replay.found) {
      if (!replay.running) this.holdUnread();
      this.update((prev) => ({ ...prev, phase: replay.running ? "ready" : "ended" }));
      this.sendNextQueued();
      return;
    }
    const pages = this.transcriptPages;
    if (!pages && this.opening) return;
    this.holdUnread();
    if (source && pages) {
      this.fullTranscript = undefined;
      this.transcriptSource = {
        ...source,
        appended: joinHistory(source.appended ?? null, this.state.model),
      };
      pages.expireCursor();
    } else {
      const earlierHistoryUnknown = this.earlierHistoryUnknown;
      this.resetTranscript(this.state.truncated);
      this.earlierHistoryUnknown = earlierHistoryUnknown;
    }
    this.update((prev) => ({
      ...prev,
      phase: "ended",
      history: joinHistory(prev.history, prev.model),
      historyPage: pages ? { hasEarlier: pages.hasEarlier, loading: false } : undefined,
      model: emptyModel(),
    }));
    this.rejectPending("the program is gone");
    this.sendNextQueued();
  }

  held(): void {
    this.update(heldTab);
  }

  protected holdUnread(): void {
    this.update((prev) => holdUnread(prev, (id) => this.hooks.relayedFrom?.(id)));
  }

  async prepareSend(): Promise<void> {
    if (!(await this.ensureRunning())) throw new Error(whyNotRunning(this, CLAUDE_NOT_RUNNING));
    this.flushNow();
  }

  send(text: string, images: ImageBlock[] = [], from?: RelaySender, id?: string): Promise<void> {
    return this.sendMessage(text, images, false, from, id);
  }

  sendNow(text: string, images: ImageBlock[] = [], from?: RelaySender, id?: string): Promise<void> {
    return this.sendMessage(text, images, true, from, id);
  }

  async submitLocal(text: string, images: ImageBlock[], now: boolean): Promise<void> {
    await this.sendMessage(text, images, now, undefined, undefined, false, true);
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
    now: boolean,
    from?: RelaySender,
    id?: string,
    queued = false,
    localSubmission = false,
  ): Promise<undefined> {
    if (!(await this.ensureRunning()))
      throw new ChatNotSentError(whyNotRunning(this, CLAUDE_NOT_RUNNING));
    await this.initializing;
    const restart = this.connectionRestart.whenIdle();
    if (restart && !(await this.connectionRestart.wait(restart)))
      throw new ChatNotSentError(this.state.error ?? CLAUDE_NOT_RUNNING);
    await this.refreshFreshInstructions();
    if (this.changingSession) throw new ChatNotSentError("Claude is changing the conversation");
    if (queued && !this.state.queue.some((entry) => entry.id === id && entry.status === "sending"))
      throw new ChatNotSentError("The conversation changed while delivering a queued message");
    const first = !this.titled && text.trim() ? text.trim() : undefined;
    if (first) {
      this.titled = true;
      this.hooks.onFirstMessage?.(first);
    }
    const message = userMessageOf(from ? relayedText(from, text) : text, images, now, id);
    if (from) this.hooks.onRelayed?.({ id: String(message.uuid), from, at: Date.now() });
    this.writingUserMessage += 1;
    try {
      await this.write(message);
      this.freshPromptSent = true;
      this.flushNow();
    } catch (error) {
      if (!localSubmission || isChatWriteRejected(error) || this.disposed) throw error;
      const uuid = String(message.uuid);
      this.flushNow();
      if (!this.sawQueuedMessage(uuid)) {
        const pending = unconfirmedMessage({ id: uuid, text, images }, error);
        this.update((prev) => ({ ...prev, queue: [...prev.queue, pending] }));
      }
      return;
    } finally {
      this.writingUserMessage -= 1;
    }
    if (id) this.hooks.onPeerWritten?.(id);
    if (first && !this.named && !this.ownName) void this.nameSession(first);
  }

  protected async nameSession(text: string): Promise<void> {
    const result = await this.request("generate_session_title", {
      description: text.slice(0, TITLE_FROM_CHARS),
      persist: true,
    }).catch(() => undefined);
    const title = typeof result?.title === "string" ? result.title.trim() : "";
    if (title) this.hooks.onTitle?.(title);
  }

  clearDraft(): void {
    this.update((prev) => (prev.draft ? { ...prev, draft: undefined } : prev));
  }

  enqueue(
    text: string,
    images: ImageBlock[] = [],
    from?: RelaySender,
    device?: string,
    id?: string,
  ): string | undefined {
    if (this.changingSession) throw new Error("Claude is changing the conversation");
    const item: QueuedMessage = {
      id: id ?? nextRequestId(),
      text,
      images,
      ...(from ? { from } : {}),
      ...(device ? { device } : {}),
    };
    this.update((prev) => ({ ...prev, queue: [...prev.queue, item] }));
    this.sendNextQueued();
    return this.state.queue.some((entry) => entry.id === item.id) ? item.id : undefined;
  }

  removeQueued(id: string): QueuedMessage | undefined {
    return removeQueuedIn(this.state, (change) => this.update(change), id);
  }

  editQueued(id: string, text: string, device?: string, from?: RelaySender): boolean {
    return editQueuedIn(this.state, (change) => this.update(change), id, text, device, from);
  }

  protected sendNextQueued(): void {
    if (this.changingSession || this.connectionRestart.whenIdle()) return;
    dispatchQueuedMessage(
      this.state.queue,
      (update) => this.update(update),
      (next) => this.sendMessage(next.text, next.images, false, next.from, next.id, true),
      isChatWriteRejected,
      (id) => this.sawQueuedMessage(id),
      () => {
        this.flushNow();
        this.sendNextQueued();
      },
      (item) => this.canSendQueued(item),
    );
  }

  protected canSendQueued(item: QueuedMessage): boolean {
    return (
      !this.disposed &&
      this.state.phase !== "held" &&
      (!this.state.model.running || item.afterTool !== undefined)
    );
  }

  protected sawQueuedMessage(id: string): boolean {
    return this.state.model.items.some((item) => item.kind === "user" && item.sentUuid === id);
  }

  async interrupt(): Promise<unknown> {
    const requestId = nextRequestId();
    try {
      return await this.request("interrupt", {}, CONTROL_TIMEOUT_MS, requestId);
    } catch (error) {
      this.flushNow();
      this.update((prev) =>
        prev.model.interruptRequestId === requestId
          ? {
              ...prev,
              model: { ...prev.model, interrupting: false, interruptRequestId: undefined },
            }
          : prev,
      );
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
