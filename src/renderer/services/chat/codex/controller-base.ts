import { CHAT_MODES } from "../../../../shared/sessions/chat-modes";
import type { CodexFork } from "../../../../shared/types/layout";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import { AgentController } from "../controller/agent-controller";
import { nextId, type PermissionAnswer } from "../controller/support";
import { FAILURE } from "../failure-text";
import type { PermissionRequest } from "../model";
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
  picksFrom,
  REQUEST_TIMEOUT_MS,
  SUPPORTED,
  suggestedPaths,
} from "./controller-support";
import { invalidateCodexHistory } from "./history-catalog";
import { type CodexMode, type CodexModel, emptyCodexModel, idKey } from "./model";
import type { profileForkSettings } from "./profile-fork";

export abstract class CodexControllerBase extends AgentController<
  CodexTabTarget,
  CodexTabHooks,
  CodexModel
> {
  get agentName() {
    return "Codex";
  }

  protected get log() {
    return log;
  }

  readonly modes = CHAT_MODES.codex;

  protected ready: Promise<boolean> = Promise.resolve(false);

  protected handshaking: Promise<boolean> | null = null;

  protected introduced: Promise<boolean> = Promise.resolve(true);

  protected rewinding = false;

  protected startingTurn?: Promise<void>;

  protected stoppingTurn?: string;

  protected deferToolSendsForTurn?: string;

  protected threadChange: Promise<void> = Promise.resolve();

  protected emptyThread?: string;

  protected canonicalCwd: string | undefined;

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

  protected limitsReadable = false;

  protected collaborationProbe?: Promise<ReturnType<typeof collaborationPresetsOf>>;

  protected collaborationChange?: Promise<void>;

  protected pickedPermissionMode?: CodexMode;

  constructor(target: CodexTabTarget, hooks: CodexTabHooks = {}) {
    super("codex", target, hooks);
    this.next = picksFrom(target.chosen);
    this.removeReceiver = addLineReceiver(this);
  }

  override get changing(): boolean {
    return this.replacing || this.rewinding;
  }

  protected planUsageReady(): boolean {
    return this.limitsReadable && this.state.phase === "ready" && this.model.process === "running";
  }

  conversationId(): string | undefined {
    return this.currentThread();
  }

  protected writing(): boolean {
    return this.startingTurn !== undefined || this.collaborationChange !== undefined;
  }

  protected emptyModel(): CodexModel {
    return emptyCodexModel();
  }

  protected override whenStarted(): Promise<boolean> {
    return this.introduced;
  }

  protected programLost(): void {
    this.limitsReadable = false;
    this.ready = Promise.resolve(false);
  }

  protected override stopParts(): void {
    super.stopParts();
    clearTimeout(this.agentRefresh);
  }

  get model(): CodexModel {
    const model = this.state.model as Partial<CodexModel>;
    return model.requests ? (model as CodexModel) : { ...emptyCodexModel(), ...model };
  }

  protected markThreadUsed(): void {
    const id = this.emptyThread;
    this.emptyThread = undefined;
    if (id && id === this.target.threadId && !this.replacing) this.hooks.onThread?.(id);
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

  protected async reply(request: PermissionRequest, answer: PermissionAnswer): Promise<void> {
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
    const promise = this.waitForReply(key, timeoutMs, `${method} timed out`);
    const written = this.write({ id, method, params });
    void written.catch((err: Error) => this.takePending(key)?.reject(err));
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
    if (this.disposed) throw new Error(FAILURE.tabClosed);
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

  protected abstract armSubagentRefresh(delay?: number): void;
  abstract ask(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  abstract availableCollaborationModes(): Promise<boolean>;
  protected abstract canSendQueued(item: QueuedMessage): boolean;
  abstract currentThread(): string | undefined;
  protected abstract forkThread(
    fork: CodexFork,
    settings?: ReturnType<typeof profileForkSettings>,
    connection?: { modelProvider: string; excludeTurns: boolean },
  ): Promise<Record<string, unknown>>;
  protected abstract tookMessage(clientId: string): boolean;
  abstract interrupt(): Promise<unknown>;
  protected abstract patchModel(patch: Partial<CodexModel>): void;
  protected abstract probeCollaborationModes(): Promise<
    Partial<Record<CodexCollaborationMode, { effort?: string }>>
  >;
  protected abstract readGoal(threadId: string | undefined): void;
  protected abstract readRateLimits(): void;
  protected abstract readThreadWhole(threadId: string): Promise<unknown>;
  protected abstract rememberThread(threadId: string): void;
  protected abstract scheduleSubagents(childId?: string): void;
  protected abstract showPicks(): void;
  protected abstract stage(fork: NonNullable<CodexTabTarget["fork"]>): Promise<boolean>;
  protected abstract start(
    options: { resetLog?: boolean; connectionChanged?: boolean },
    catalogOnly?: boolean,
    forkSettings?: ReturnType<typeof profileForkSettings>,
  ): Promise<boolean>;
}
