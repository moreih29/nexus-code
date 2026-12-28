import type { ProfileConnection } from "../../../../shared/agent-profiles/connection";
import { defaultProfileId } from "../../../../shared/agent-profiles/profiles";
import type { Logger } from "../../../../shared/log/types";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import type { ChatChosen } from "../../../../shared/types/layout";
import { ipcCallResult } from "../../../ipc/client";
import { FAILURE, PROGRAM_EXITED } from "../failure-text";
import type { ChatLine, ChatModel, PermissionRequest } from "../model";
import { planUsageKeyFor, registerPlanSource } from "../plan-usage";
import {
  type ChatTabState,
  type CommandCard,
  chatKey,
  emptyTabState,
  useChatStore,
} from "../store";
import { attachToTab } from "../tab-core";
import { LiveLines } from "../transport/live-lines";
import { clearObservedQueued } from "../transport/queue";
import {
  type AgentHooks,
  type AgentTarget,
  nextId,
  type PendingReply,
  type PermissionAnswer,
  phaseAfter,
  type Reply,
  savedConnection,
} from "./support";

const FLUSH_MS = 16;

export abstract class AgentControllerBase<
  Target extends AgentTarget,
  Hooks extends AgentHooks<Model>,
  Model extends ChatModel,
> {
  abstract get agentName(): string;

  protected abstract get log(): Logger;

  abstract get model(): Model;

  readonly key: string;

  protected target: Target;

  protected hooks: Hooks;

  protected connection: ProfileConnection | undefined;

  protected disposed = false;

  protected titled = false;

  protected replacing = false;

  protected sandboxSessionId = crypto.randomUUID();

  protected readonly pending = new Map<string, PendingReply>();

  protected buffered: ChatLine[] = [];

  protected flushTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly live = new LiveLines();

  protected removeReceiver?: () => void;

  private readonly leavePlanUsage: () => void;

  constructor(
    readonly agent: ChatAgent,
    target: Target,
    hooks: Hooks,
  ) {
    this.target = target;
    this.hooks = hooks;
    this.key = chatKey(target.workspaceId, target.tabId);
    this.connection = savedConnection(agent, target.profileId);
    this.leavePlanUsage = registerPlanSource({
      agent,
      usageKey: () => this.usageKey(),
      ready: () => this.planUsageReady(),
      busy: () => this.model.running,
      fetchUsage: () => this.readPlanUsage(),
    });
  }

  protected abstract planUsageReady(): boolean;
  protected abstract readPlanUsage(): Promise<Reply>;
  protected abstract inspectLine(line: ChatLine): void;
  protected abstract endsTurn(line: ChatLine, model?: Model): boolean;
  protected abstract applied(before: Model, lines: readonly ChatLine[]): Model;
  protected abstract changed(before: Model, model: Model, lines: readonly ChatLine[]): void;
  protected abstract sawQueuedMessage(id: string): boolean;
  protected abstract sendNextQueued(): void;
  protected abstract programLost(): void;
  protected abstract stopParts(): void;
  protected abstract released(): void;
  protected abstract reply(request: PermissionRequest, answer: PermissionAnswer): Promise<void>;

  get state(): ChatTabState {
    return useChatStore.getState().tabs[this.key] ?? emptyTabState();
  }

  get profileId(): string {
    return this.target.profileId ?? defaultProfileId(this.agent);
  }

  get changing(): boolean {
    return this.replacing;
  }

  get sandboxSession(): string | null {
    this.flushNow();
    return this.disposed || this.changing ? null : this.sandboxSessionId;
  }

  abstract conversationId(): string | undefined;
  abstract pickedChoice(): ChatChosen | undefined;

  inherited(): { profileId: string; chosen?: ChatChosen; instructions?: string } {
    const instructions = this.hooks.instructions?.(this.conversationId());
    const chosen = this.pickedChoice();
    return {
      profileId: this.profileId,
      ...(instructions ? { instructions } : {}),
      ...(chosen ? { chosen } : {}),
    };
  }

  usageKey(): string {
    return planUsageKeyFor(this.agent, this.target.workspaceId, this.target.profileId);
  }

  setHooks(hooks: Hooks): void {
    this.hooks = hooks;
  }

  protected update(update: (prev: ChatTabState) => ChatTabState): void {
    if (this.disposed) return;
    const { items } = this.state.model;
    useChatStore.getState().update(this.key, update);
    if (
      this.state.model.items !== items &&
      this.state.queue.some((item) => item.status === "unconfirmed")
    )
      this.update((prev) => clearObservedQueued(prev, (id) => this.sawQueuedMessage(id)));
  }

  protected changingMessage(): string {
    return `${this.agentName} is changing the conversation`;
  }

  protected refuseWhileChanging(): void {
    if (this.changing) throw new Error(this.changingMessage());
  }

  protected waitForReply(key: string, timeoutMs: number, late: string): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(late));
      }, timeoutMs);
      this.pending.set(key, { resolve, reject, timer });
    });
  }

  protected takePending(key: string): PendingReply | undefined {
    const entry = this.pending.get(key);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    this.pending.delete(key);
    return entry;
  }

  protected rejectPending(reason: string): void {
    for (const key of [...this.pending.keys()]) this.takePending(key)?.reject(new Error(reason));
  }

  async answerPermission(request: PermissionRequest, answer: PermissionAnswer): Promise<void> {
    this.flushNow();
    if (!this.model.permissions.includes(request)) return;
    await this.reply(request, answer);
  }

  receive(line: ChatLine): void {
    if (this.disposed) return;
    this.inspectLine(line);
    if (this.live.holds(line)) return;
    this.buffered.push(line);
    if (this.hooks.onTurnEnd && this.endsTurn(line)) this.flushNow();
    else if (this.flushTimer === null)
      this.flushTimer = setTimeout(() => this.flushNow(), FLUSH_MS);
  }

  flushNow(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.buffered.length === 0) return;
    const lines = this.buffered;
    this.buffered = [];
    const before = this.model;
    const model = this.applied(before, lines);
    if (model === before) return;
    this.update((prev) => ({ ...prev, model, phase: phaseAfter(prev.phase, model) }));
    this.changed(before, model, lines);
    if (model.lastResult !== before.lastResult && lines.some((line) => this.endsTurn(line, model)))
      this.hooks.onTurnEnd?.(model);
    if (this.queueMayMove(before, model)) this.sendNextQueued();
    if (model.process === "exited" && before.process !== "exited") {
      this.programLost();
      this.rejectPending(PROGRAM_EXITED);
    }
  }

  protected queueMayMove(before: Model, model: Model): boolean {
    return before.running && !model.running;
  }

  protected clearInterrupt(requestId: string): void {
    this.update((prev) =>
      prev.model.interruptRequestId === requestId
        ? { ...prev, model: { ...prev.model, interrupting: false, interruptRequestId: undefined } }
        : prev,
    );
  }

  clearDraft(): void {
    this.update((prev) => (prev.draft ? { ...prev, draft: undefined } : prev));
  }

  showCard(card: Omit<CommandCard, "id">): string {
    const id = nextId();
    this.update((prev) => ({ ...prev, card: { ...card, id } }));
    return id;
  }

  updateCard(id: string, patch: Partial<Omit<CommandCard, "id">>): void {
    this.update((prev) =>
      prev.card?.id === id ? { ...prev, card: { ...prev.card, ...patch } } : prev,
    );
  }

  closeCard(): void {
    this.update((prev) => (prev.card ? { ...prev, card: undefined } : prev));
  }

  attach(name: string, data: string): Promise<string> {
    return attachToTab(this.target, name, data);
  }

  async close(): Promise<void> {
    const { workspaceId, tabId } = this.target;
    this.dispose();
    await ipcCallResult("chat", "close", { workspaceId, tabId }).catch(() => {});
  }

  dispose(): void {
    if (this.disposed) return;
    this.rejectPending(FAILURE.tabClosed);
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.disposed = true;
    this.stopParts();
    this.removeReceiver?.();
    this.leavePlanUsage();
    useChatStore.getState().remove(this.key);
    this.released();
  }
}
