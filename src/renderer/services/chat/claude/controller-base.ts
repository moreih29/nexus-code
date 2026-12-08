import type { ProfileConnection } from "../../../../shared/agent-profiles/connection";
import { defaultProfileId } from "../../../../shared/agent-profiles/profiles";
import type { ChatChosen } from "../../../../shared/types/layout";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import type { ChatLine, PermissionRequest } from "../model";
import { planUsageKeyFor, registerPlanSource } from "../plan-usage";
import { type ChatTabState, chatKey, emptyTabState, useChatStore } from "../store";
import { type ReplayResult, ResyncRetry } from "../tab-core";
import { ConnectionRestart } from "../transport/connection-restart";
import { LiveLines } from "../transport/live-lines";
import { ProgramStartup, stopChatProgram } from "../transport/program-startup";
import { addLineReceiver } from "../transport/receivers";
import {
  type ChatTabHooks,
  type ChatTabTarget,
  CONTROL_TIMEOUT_MS,
  log,
  nextRequestId,
  type PendingControl,
  type PermissionAnswer,
  profileArg,
  type StartArgs,
  savedProfileConnection,
  type TranscriptSource,
  USAGE_TIMEOUT_MS,
} from "./controller-support";
import { claudeModelCatalogKey } from "./model-catalog";
import type { TranscriptPages } from "./transcript-pages";
import { supportsControl } from "./versions";

export abstract class ChatControllerBase {
  readonly key: string;

  protected target: ChatTabTarget;

  protected hooks: ChatTabHooks;

  protected launchInstructions: string | undefined;

  protected freshPromptSent = false;

  protected flags: Record<string, unknown> = {};

  protected chosenModel: string | undefined;

  protected connection: ProfileConnection | undefined;

  protected lastMode: string | undefined;

  protected modePicks = 0;

  protected changingSession = false;

  protected initializing: Promise<void> = Promise.resolve();

  protected readonly startup = new ProgramStartup(() =>
    stopChatProgram(this.target.workspaceId, this.target.tabId),
  );

  protected writingUserMessage = 0;

  protected readonly connectionRestart = new ConnectionRestart(
    (profileId) => {
      if (this.disposed || this.profileId !== profileId) return "skip";
      const { model, phase, queue } = this.state;
      if (
        this.opening ||
        this.startup.pending ||
        this.changingSession ||
        this.writingUserMessage ||
        this.buffered.length ||
        phase === "held" ||
        model.running ||
        model.streaming !== null ||
        Object.values(model.tasks).some((task) => task.status === "running") ||
        queue.some((item) => item.status === "sending")
      )
        return "wait";
      return model.process === "running" ||
        ((phase === "ended" || phase === "failed") && this.sessionId)
        ? "ready"
        : "skip";
    },
    () => this.restartProgram(true),
    () => {
      this.refreshContext();
      this.sendNextQueued();
    },
    (error) => log.warn(`Claude could not restart after a profile edit: ${String(error)}`),
  );

  protected readonly resyncRetry = new ResyncRetry(
    () => !this.disposed && this.state.phase === "held",
    () => void this.resync(),
  );

  protected mcpEmptyAsks = 0;

  protected contextAsks = 0;

  protected contextBaseAsked = false;

  protected buffered: ChatLine[] = [];

  protected flushTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly live = new LiveLines();

  protected remoteControlChange: Promise<unknown> = Promise.resolve();

  protected readonly pending = new Map<string, PendingControl>();

  protected opening: Promise<void> | null = null;

  protected shown: Promise<void> | null = null;

  protected disposed = false;

  protected transcriptSource: TranscriptSource | undefined;

  protected transcriptPages: TranscriptPages | undefined;

  protected earlierHistoryUnknown = false;

  protected liveGoalChanged = false;

  protected fullTranscript: Promise<void> | undefined;

  protected publicHistory = false;

  protected titled = false;

  protected subagentsReading = new Set<string>();

  protected subagentsMissing = new Set<string>();

  protected readonly leavePlanUsage: () => void;

  protected readonly removeReceiver?: () => void;

  protected initPending = false;

  protected sessionName: string | undefined;

  protected sessionId: string | undefined;

  protected sandboxSessionId = crypto.randomUUID();

  protected pendingName: string | undefined;

  protected named = false;

  protected ownName: string | undefined;

  get profileId(): string {
    return this.target.profileId ?? defaultProfileId("claude");
  }

  get claudeProfileDefaultModel(): string | undefined {
    const connection = this.connection;
    return connection?.method === "custom" ? connection.defaultModel : undefined;
  }

  get modelCatalogKey(): string {
    return claudeModelCatalogKey(this.target.workspaceId, this.target.profileId);
  }

  inherited(): { profileId: string; chosen?: ChatChosen; instructions?: string } {
    const effort = typeof this.flags.effortLevel === "string" ? this.flags.effortLevel : undefined;
    const chosen: ChatChosen = {
      ...(this.chosenModel ? { model: this.chosenModel } : {}),
      ...(effort ? { effort } : {}),
    };
    const instructions = this.hooks.instructions?.(this.sessionId);
    return {
      profileId: this.profileId,
      ...(instructions ? { instructions } : {}),
      ...(chosen.model || chosen.effort ? { chosen } : {}),
    };
  }

  constructor(
    target: ChatTabTarget,
    hooks: ChatTabHooks = {},
    { receiveAgentEvents = false }: { receiveAgentEvents?: boolean } = {},
  ) {
    this.target = target;
    this.hooks = hooks;
    this.connection = savedProfileConnection(target.profileId);
    this.key = chatKey(target.workspaceId, target.tabId);
    if (receiveAgentEvents) this.removeReceiver = addLineReceiver(this, true);
    this.sessionId = target.sessionId;
    this.chosenModel = target.chosen?.model;
    if (target.chosen?.effort) this.flags = { effortLevel: target.chosen.effort };
    this.leavePlanUsage = registerPlanSource({
      agent: "claude",
      usageKey: () => this.usageKey(),
      ready: () => this.lineCanAsk() && !this.initPending && this.supports("get_usage"),
      busy: () => this.state.model.running,
      fetchUsage: () => this.readPlanUsage(),
    });
  }

  protected readPlanUsage(): Promise<Record<string, unknown>> {
    return this.request("get_usage", this.panelParams("usage"), USAGE_TIMEOUT_MS);
  }

  usageKey(): string {
    return planUsageKeyFor("claude", this.target.workspaceId, this.target.profileId);
  }

  get state(): ChatTabState {
    return useChatStore.getState().tabs[this.key] ?? emptyTabState();
  }

  setHooks(hooks: ChatTabHooks): void {
    this.hooks = hooks;
  }

  protected update(update: (prev: ChatTabState) => ChatTabState): void {
    if (this.disposed) return;
    useChatStore.getState().update(this.key, update);
  }

  get isOpening(): boolean {
    return this.opening !== null;
  }

  supports(subtype: string): boolean {
    return supportsControl(this.state.version ?? this.state.model.version, subtype);
  }

  async answerPermission(request: PermissionRequest, answer: PermissionAnswer): Promise<void> {
    let body: Record<string, unknown>;
    switch (answer.kind) {
      case "allow":
        body = {
          behavior: "allow",
          updatedInput: answer.updatedInput ?? request.input,
          ...(answer.updatedPermissions ? { updatedPermissions: answer.updatedPermissions } : {}),
        };
        break;
      case "allow-always":
        body = {
          behavior: "allow",
          updatedInput: request.input,
          updatedPermissions: answer.suggestions ?? request.suggestions,
        };
        break;
      case "deny":
        body = { behavior: "deny", message: answer.message || "The user denied this." };
        break;
      case "deny-stop":
        body = {
          behavior: "deny",
          message: answer.message || "The user denied this.",
          interrupt: true,
        };
        break;
    }
    await this.write({
      type: "control_response",
      response: { subtype: "success", request_id: request.requestId, response: body },
    });
    const open = this.state.model.permissions.some((p) => p.requestId !== request.requestId);
    if (!open) {
      const { workspaceId, tabId } = this.target;
      const stopped = answer.kind === "deny-stop";
      ipcCallResult("claude", "answeredInChat", { workspaceId, tabId, stopped }).catch(
        (err: Error) => log.warn(`answer not told: ${err.message}`),
      );
    }
  }

  request(
    subtype: string,
    params: Record<string, unknown>,
    timeoutMs = CONTROL_TIMEOUT_MS,
    id = nextRequestId(),
  ): Promise<Record<string, unknown>> {
    if (!this.supports(subtype)) {
      return Promise.reject(new Error(`${subtype} needs a newer Claude Code`));
    }
    const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${subtype} got no answer`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
    this.write({ type: "control_request", request_id: id, request: { subtype, ...params } }).catch(
      (err: Error) => {
        const entry = this.pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(id);
        entry.reject(err);
      },
    );
    return promise;
  }

  protected async write(message: Record<string, unknown>): Promise<void> {
    if (this.disposed) throw new Error("the tab closed");
    const { workspaceId, tabId } = this.target;
    const instructions =
      message.type === "user" ? this.hooks.instructions?.(this.sessionId) : undefined;
    unwrapIpcResult(
      await ipcCallResult("chat", "send", {
        workspaceId,
        tabId,
        message,
        ...(instructions === undefined
          ? {}
          : { instructions, ...profileArg(this.target.profileId) }),
      }),
    );
  }

  protected abstract askPanel(part: "context" | "usage" | "mcp", subtype: string): void;
  protected abstract ensureRunning(): Promise<boolean>;
  abstract flushNow(): void;
  abstract held(): void;
  abstract receive(line: ChatLine): void;
  protected abstract lineCanAsk(): boolean;
  protected abstract panelParams(part: "context" | "usage" | "mcp"): Record<string, unknown>;
  protected abstract refreshContext(retry?: boolean): void;
  protected abstract refreshFreshInstructions(): Promise<void>;
  protected abstract rejectPending(reason: string): void;
  protected abstract replay(afterSeq?: number): Promise<ReplayResult>;
  protected abstract requestModel(model: string): Promise<Record<string, unknown>>;
  protected abstract restartProgram(connectionChanged?: boolean): Promise<boolean>;
  abstract resync(): Promise<void>;
  protected abstract retellName(): void;
  protected abstract sendNextQueued(): void;
  protected abstract start(resume: StartArgs): Promise<boolean>;
  protected abstract syncGoal(latestPage?: boolean): Promise<void>;
}
