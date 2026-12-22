import type { RelaySender } from "../../../../shared/chat/relay";
import { whyNotRunning } from "../conversation-gone";
import type { ChatModel, ImageBlock } from "../model";
import { editQueuedIn, removeQueuedIn } from "../tab-core";
import {
  ChatNotSentError,
  dispatchQueuedMessage,
  isChatWriteRejected,
  type QueuedMessage,
  unconfirmedMessage,
} from "../transport/queue";
import { AgentControllerProgram } from "./program";
import {
  type AgentHooks,
  type AgentTarget,
  type HeldMessage,
  nextId,
  type SendOptions,
} from "./support";

export abstract class AgentController<
  Target extends AgentTarget,
  Hooks extends AgentHooks<Model>,
  Model extends ChatModel,
> extends AgentControllerProgram<Target, Hooks, Model> {
  protected abstract sendMessage(
    text: string,
    images: ImageBlock[],
    options: SendOptions,
  ): Promise<HeldMessage | undefined>;
  protected abstract canSendQueued(item: QueuedMessage): boolean;
  protected abstract deliver(item: QueuedMessage): Promise<QueuedMessage | undefined>;

  protected refused(error: unknown): boolean {
    return isChatWriteRejected(error);
  }

  protected notRunning(): string {
    return whyNotRunning(this, `${this.agentName} is not running`);
  }

  async prepareSend(): Promise<void> {
    if (!(await this.ensureRunning())) throw new Error(this.notRunning());
    this.flushNow();
  }

  async send(
    text: string,
    images: ImageBlock[] = [],
    from?: RelaySender,
    id?: string,
  ): Promise<void> {
    await this.sendMessage(text, images, { from, id });
  }

  async sendNow(
    text: string,
    images: ImageBlock[] = [],
    from?: RelaySender,
    id?: string,
  ): Promise<void> {
    await this.sendMessage(text, images, { from, id, now: true });
  }

  async submitLocal(text: string, images: ImageBlock[], now: boolean): Promise<void> {
    await this.sendMessage(text, images, { now, localSubmission: true });
  }

  protected async settleRestart(): Promise<void> {
    const restart = this.connectionRestart.whenIdle();
    if (restart && !(await this.connectionRestart.wait(restart)))
      throw new ChatNotSentError(this.state.error ?? `${this.agentName} is not running`);
  }

  protected checkSendable({ queued }: SendOptions): void {
    if (this.changing) throw new ChatNotSentError(this.changingMessage());
    if (
      queued &&
      !this.state.queue.some((entry) => entry.id === queued.id && entry.status === "sending")
    )
      throw new ChatNotSentError("The conversation changed while delivering a queued message");
  }

  protected keepUnconfirmed(
    message: Pick<QueuedMessage, "id" | "text" | "images" | "clientUserMessageId">,
    error: unknown,
    seen: () => boolean,
  ): void {
    this.flushNow();
    if (seen()) return;
    const { clientUserMessageId } = message;
    const pending = {
      ...unconfirmedMessage(message, error),
      ...(clientUserMessageId ? { clientUserMessageId } : {}),
    };
    this.update((prev) => ({ ...prev, queue: [...prev.queue, pending] }));
  }

  protected hold({ id = nextId(), ...message }: Omit<QueuedMessage, "id"> & { id?: string }) {
    this.refuseWhileChanging();
    const { text, images, afterTool, clientUserMessageId, from, device } = message;
    const item: QueuedMessage = {
      id,
      text,
      images,
      ...(afterTool !== undefined ? { afterTool } : {}),
      ...(clientUserMessageId ? { clientUserMessageId } : {}),
      ...(from ? { from } : {}),
      ...(device ? { device } : {}),
    };
    this.update((prev) => ({ ...prev, queue: [...prev.queue, item] }));
    this.sendNextQueued();
    return id;
  }

  enqueue(
    text: string,
    images: ImageBlock[] = [],
    from?: RelaySender,
    device?: string,
    id?: string,
  ): string | undefined {
    const heldId = this.hold({ id, text, images, from, device });
    return this.state.queue.some((entry) => entry.id === heldId) ? heldId : undefined;
  }

  removeQueued(id: string): QueuedMessage | undefined {
    return removeQueuedIn(this.state, (change) => this.update(change), id);
  }

  editQueued(id: string, text: string, device?: string, from?: RelaySender): boolean {
    return editQueuedIn(this.state, (change) => this.update(change), id, text, device, from);
  }

  protected override sendNextQueued(): void {
    if (this.changing || this.connectionRestart.whenIdle()) return;
    dispatchQueuedMessage(
      this.state.queue,
      (update) => this.update(update),
      (item) => this.deliver(item),
      (error) => this.refused(error),
      (id) => this.sawQueuedMessage(id),
      () => {
        this.flushNow();
        this.sendNextQueued();
      },
      (item) => !this.disposed && this.state.phase !== "held" && this.canSendQueued(item),
    );
  }
}
