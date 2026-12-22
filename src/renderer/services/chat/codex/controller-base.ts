import type { ProfileConnection } from "../../../../shared/agent-profiles/connection";
import type { RelaySender } from "../../../../shared/chat/relay";
import { CHAT_MODES } from "../../../../shared/sessions/chat-modes";
import type { CodexFork } from "../../../../shared/types/layout";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import type { PermissionAnswer } from "../claude/controller";
import type { ChatLine, ImageBlock, PermissionRequest } from "../model";
import { planUsageKeyFor, registerPlanSource } from "../plan-usage";
import { type ChatTabState, chatKey, emptyTabState, useChatStore } from "../store";
import { attachToTab, type ReplayResult, ResyncRetry } from "../tab-core";
import { ConnectionRestart } from "../transport/connection-restart";
import { LiveLines } from "../transport/live-lines";
import { ProgramStartup, stopChatProgram } from "../transport/program-startup";
import type { QueuedMessage } from "../transport/queue";
import { addLineReceiver } from "../transport/receivers";
import type { CodexCollaborationMode, collaborationPresetsOf } from "./collaboration";
import {
  answerOf,
  type CodexPicks,
  type CodexTabHooks,
  type CodexTabTarget,
  HISTORY_MUTATIONS,
  log,
  nextId,
  type Pending,
  picksFrom,
  REQUEST_TIMEOUT_MS,
  SUPPORTED,
  savedProfileConnection,
  suggestedPaths,
} from "./controller-support";
import { invalidateCodexHistory } from "./history-catalog";
import { type CodexMode, type CodexModel, emptyCodexModel, idKey } from "./model";
import type { profileForkSettings } from "./profile-fork";

export abstract class CodexControllerBase {
  readonly key: string;

  readonly modes = CHAT_MODES.codex;

  protected target: CodexTabTarget;

  protected hooks: CodexTabHooks;

  protected readonly pending = new Map<string, Pending>();

  protected buffered: ChatLine[] = [];

  protected readonly live = new LiveLines();

  protected flushTimer: ReturnType<typeof setTimeout> | null = null;

  protected opening: Promise<void> | null = null;

  protected readonly startup = new ProgramStartup(() =>
    stopChatProgram(this.target.workspaceId, this.target.tabId),
  );

  protected readonly connectionRestart = new ConnectionRestart(
    (profileId) => {
      if (this.disposed || this.profileId !== profileId) return "skip";
      const { phase, queue } = this.state;
      const model = this.model;
      if (
        this.opening ||
        this.startup.pending ||
        this.rewinding ||
        this.resumingSelection ||
        this.startingTurn ||
        this.collaborationChange ||
        this.buffered.length ||
        phase === "held" ||
        model.running ||
        Object.values(model.tasks).some((task) => task.status === "running") ||
        queue.some((item) => item.status === "sending")
      )
        return "wait";
      return model.process === "running" ||
        ((phase === "ended" || phase === "failed") && this.currentThread())
        ? "ready"
        : "skip";
    },
    () => this.restartProgram(true),
    () => this.sendNextQueued(),
    (error) => log.warn(`Codex could not restart after a profile edit: ${String(error)}`),
  );

  protected readonly resyncRetry = new ResyncRetry(
    () => !this.disposed && this.state.phase === "held",
    () => void this.resync(),
  );

  protected ready: Promise<boolean> = Promise.resolve(false);

  protected handshaking: Promise<boolean> | null = null;

  protected introduced: Promise<boolean> = Promise.resolve(true);

  protected disposed = false;

  protected titled = false;

  protected rewinding = false;

  protected startingTurn?: Promise<void>;

  protected stoppingTurn?: string;

  protected deferToolSendsForTurn?: string;

  protected resumingSelection = false;
  protected threadChange: Promise<void> = Promise.resolve();

  protected sandboxSessionId = crypto.randomUUID();

  protected emptyThread?: string;

  protected canonicalCwd: string | undefined;

  protected connection: ProfileConnection | undefined;

  protected agentRefresh: ReturnType<typeof setTimeout> | undefined;

  protected readonly readingAgents = new Map<string, Promise<void>>();

  protected readonly readAgentAt = new Map<string, number>();

  protected readonly readAgentVersion = new Map<string, number>();

  protected readonly dirtyAgents = new Set<string>();

  protected discoverAgents = false;

  protected refreshingAgents = false;

  protected mcpRead: object | undefined;

  protected next: CodexPicks = {};

  protected turnPicks?: { threadId: string; clientId: string; picks: CodexPicks };

  protected readonly removeReceiver: () => void;

  protected readonly leavePlanUsage: () => void;

  protected limitsReadable = false;

  protected collaborationProbe?: Promise<ReturnType<typeof collaborationPresetsOf>>;

  protected collaborationChange?: Promise<void>;

  protected pickedPermissionMode?: CodexMode;

  constructor(target: CodexTabTarget, hooks: CodexTabHooks = {}) {
    this.target = target;
    this.hooks = hooks;
    this.connection = savedProfileConnection(target.profileId);
    this.key = chatKey(target.workspaceId, target.tabId);
    this.next = picksFrom(target.chosen);
    this.removeReceiver = addLineReceiver(this);
    this.leavePlanUsage = registerPlanSource({
      agent: "codex",
      usageKey: () => this.usageKey(),
      ready: () =>
        this.limitsReadable && this.state.phase === "ready" && this.model.process === "running",
      busy: () => this.model.running,
      fetchUsage: () => this.readPlanUsage(),
    });
  }

  usageKey(): string {
    return planUsageKeyFor("codex", this.target.workspaceId, this.target.profileId);
  }

  get state(): ChatTabState {
    return useChatStore.getState().tabs[this.key] ?? emptyTabState();
  }

  get model(): CodexModel {
    const model = this.state.model as Partial<CodexModel>;
    return model.requests ? (model as CodexModel) : { ...emptyCodexModel(), ...model };
  }

  setHooks(hooks: CodexTabHooks): void {
    this.hooks = hooks;
  }

  protected update(update: (prev: ChatTabState) => ChatTabState): void {
    if (this.disposed) return;
    useChatStore.getState().update(this.key, update);
  }

  protected markThreadUsed(): void {
    const id = this.emptyThread;
    this.emptyThread = undefined;
    if (id && id === this.target.threadId && !this.resumingSelection) this.hooks.onThread?.(id);
  }

  get isOpening(): boolean {
    return this.opening !== null;
  }

  supports(subtype: string): boolean {
    return SUPPORTED.has(subtype);
  }

  async fileSuggestions(query: string): Promise<string[]> {
    const { phase } = this.state;
    if (phase !== "ready" || this.model.process !== "running" || !query) return [];
    const result = await this.request("fuzzyFileSearch", {
      query,
      roots: [this.target.cwd],
      cancellationToken: null,
    });
    return suggestedPaths(result.files);
  }

  attach(name: string, data: string): Promise<string> {
    return attachToTab(this.target, name, data);
  }

  async answerPermission(request: PermissionRequest, answer: PermissionAnswer): Promise<void> {
    this.flushNow();
    if (!this.model.permissions.includes(request)) return;
    const asked = this.model.requests[request.requestId];
    if (!asked) return;
    const id = JSON.parse(request.requestId) as string | number;
    const result = answerOf(asked.method, asked.params, answer);
    await this.write({ id, result });
    if (answer.kind === "deny-stop" && asked.method === "item/permissions/requestApproval") {
      this.flushNow();
      const { threadId, turnId, running } = this.model;
      if (running && turnId && threadId === asked.params.threadId && turnId === asked.params.turnId)
        await this.interrupt();
    }
    const message = answer.kind === "deny" ? answer.message : undefined;
    if (message) await this.sendNow(message).catch(() => {});
  }

  protected request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    return this.requestWithWrite(method, params, timeoutMs).reply;
  }

  protected requestWithWrite(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): { written: Promise<void>; reply: Promise<Record<string, unknown>>; key: string } {
    const id = nextId();
    const key = idKey(id) as string;
    const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(key, { resolve, reject, timer });
    });
    const written = this.write({ id, method, params });
    void written.catch((err: Error) => {
      const entry = this.pending.get(key);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(key);
      entry.reject(err);
    });
    if (HISTORY_MUTATIONS.has(method)) {
      const reply = promise.then((result) => {
        invalidateCodexHistory(this.target.workspaceId);
        return result;
      });
      return { reply, written, key };
    }
    return { reply: promise, written, key };
  }

  protected async write(message: Record<string, unknown>): Promise<void> {
    if (this.disposed) throw new Error("the tab closed");
    const { workspaceId, tabId } = this.target;
    const turn = message.method === "turn/start";
    unwrapIpcResult(
      await ipcCallResult("chat", "send", {
        workspaceId,
        tabId,
        message,
        ...(turn && this.target.profileId ? { profileId: this.target.profileId } : {}),
        ...(turn && this.hooks.instructions
          ? { instructions: this.hooks.instructions(this.currentThread()) }
          : {}),
      }),
    );
  }

  protected async ensureRunning(): Promise<boolean> {
    if (this.disposed || this.resumingSelection) return false;
    if (this.opening) {
      await this.opening;
      if (this.state.phase === "failed") return false;
    }
    if (this.startup.pending) return this.startup.pending;
    this.flushNow();
    const restart = this.connectionRestart.whenIdle();
    if (restart) return this.connectionRestart.wait(restart);
    const { phase } = this.state;
    if (phase === "ready" && this.model.process === "running") return this.introduced;
    if (phase === "held" || phase === "not-found") return false;
    return (await this.start({})) && (await this.introduced);
  }

  protected abstract armSubagentRefresh(delay?: number): void;
  abstract ask(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  abstract availableCollaborationModes(): Promise<boolean>;
  protected abstract canSendQueued(item: QueuedMessage): boolean;
  abstract currentThread(): string | undefined;
  abstract flushNow(): void;
  abstract held(): void;
  abstract receive(line: ChatLine): void;
  protected abstract forkThread(
    fork: CodexFork,
    settings?: ReturnType<typeof profileForkSettings>,
    connection?: { modelProvider: string; excludeTurns: boolean },
  ): Promise<Record<string, unknown>>;
  protected abstract holdMessage(
    text: string,
    images: ImageBlock[],
    from?: RelaySender,
    device?: string,
    id?: string,
    afterTool?: number,
    clientUserMessageId?: string,
  ): string;
  abstract interrupt(): Promise<unknown>;
  protected abstract patchModel(patch: Partial<CodexModel>): void;
  abstract prepareSend(): Promise<void>;
  protected abstract probeCollaborationModes(): Promise<
    Partial<Record<CodexCollaborationMode, { effort?: string }>>
  >;
  abstract get profileId(): string;
  protected abstract readGoal(threadId: string | undefined): void;
  protected abstract readPlanUsage(): Promise<Record<string, unknown>>;
  protected abstract readRateLimits(): void;
  protected abstract readThreadWhole(threadId: string): Promise<unknown>;
  protected abstract rejectPending(reason: string): void;
  protected abstract rememberThread(threadId: string): void;
  protected abstract replay(afterSeq?: number): Promise<ReplayResult>;
  protected abstract restartProgram(connectionChanged?: boolean): Promise<boolean>;
  abstract resync(): Promise<void>;
  protected abstract scheduleSubagents(childId?: string): void;
  protected abstract sendNextQueued(): void;
  abstract sendNow(text: string, images?: ImageBlock[]): Promise<void>;
  protected abstract showPicks(): void;
  protected abstract stage(fork: NonNullable<CodexTabTarget["fork"]>): Promise<boolean>;
  protected abstract start(
    options: { resetLog?: boolean; connectionChanged?: boolean },
    catalogOnly?: boolean,
    forkSettings?: ReturnType<typeof profileForkSettings>,
  ): Promise<boolean>;
}
