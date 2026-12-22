import type { RelaySender } from "../../../../shared/chat/relay";
import type { ChatChosen } from "../../../../shared/types/layout";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import { AgentController } from "../controller/agent-controller";
import { nextId, type PermissionAnswer } from "../controller/support";
import type { ChatModel, PermissionRequest } from "../model";
import { emptyModel } from "../model";
import { addLineReceiver } from "../transport/receivers";
import {
  type ChatTabHooks,
  type ChatTabTarget,
  CONTROL_TIMEOUT_MS,
  log,
  profileArg,
  type StartArgs,
  type TranscriptSource,
  USAGE_TIMEOUT_MS,
} from "./controller-support";
import { claudeModelCatalogKey } from "./model-catalog";
import type { TranscriptPages } from "./transcript-pages";
import { supportsControl } from "./versions";

export abstract class ChatControllerBase extends AgentController<
  ChatTabTarget,
  ChatTabHooks,
  ChatModel
> {
  get agentName() {
    return "Claude";
  }

  protected get log() {
    return log;
  }

  get model(): ChatModel {
    return this.state.model;
  }

  protected launchInstructions: string | undefined;

  protected freshPromptSent = false;

  protected flags: Record<string, unknown> = {};

  protected chosenModel: string | undefined;

  protected lastMode: string | undefined;

  protected modePicks = 0;

  protected initializing: Promise<void> = Promise.resolve();

  protected writingUserMessage = 0;

  protected mcpEmptyAsks = 0;

  protected contextAsks = 0;

  protected contextBaseAsked = false;

  protected remoteControlChange: Promise<unknown> = Promise.resolve();

  protected transcriptSource: TranscriptSource | undefined;

  protected transcriptPages: TranscriptPages | undefined;

  protected earlierHistoryUnknown = false;

  protected liveGoalChanged = false;

  protected fullTranscript: Promise<void> | undefined;

  protected publicHistory = false;

  protected subagentsReading = new Set<string>();

  protected subagentsMissing = new Set<string>();

  protected initPending = false;

  protected sessionName: string | undefined;

  protected sessionId: string | undefined;

  protected pendingName: string | undefined;

  protected named = false;

  protected ownName: string | undefined;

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
    super("claude", target, hooks);
    if (receiveAgentEvents) this.removeReceiver = addLineReceiver(this, true);
    this.sessionId = target.sessionId;
    this.chosenModel = target.chosen?.model;
    if (target.chosen?.effort) this.flags = { effortLevel: target.chosen.effort };
  }

  protected planUsageReady(): boolean {
    return this.lineCanAsk() && !this.initPending && this.supports("get_usage");
  }

  protected readPlanUsage(): Promise<Record<string, unknown>> {
    return this.request("get_usage", this.panelParams("usage"), USAGE_TIMEOUT_MS);
  }

  supports(subtype: string): boolean {
    return supportsControl(this.state.version ?? this.state.model.version, subtype);
  }

  protected async reply(request: PermissionRequest, answer: PermissionAnswer): Promise<void> {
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
    const open = this.model.permissions.some((p) => p.requestId !== request.requestId);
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
    id = nextId(),
  ): Promise<Record<string, unknown>> {
    if (!this.supports(subtype)) {
      return Promise.reject(new Error(`${subtype} needs a newer Claude Code`));
    }
    const promise = this.waitForReply(id, timeoutMs, `${subtype} got no answer`);
    this.write({ type: "control_request", request_id: id, request: { subtype, ...params } }).catch(
      (err: Error) => this.takePending(id)?.reject(err),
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
  protected abstract lineCanAsk(): boolean;
  protected abstract panelParams(part: "context" | "usage" | "mcp"): Record<string, unknown>;
  protected conversationId(): string | undefined {
    return this.sessionId;
  }

  protected writing(): boolean {
    return this.writingUserMessage > 0;
  }

  protected emptyModel(): ChatModel {
    return emptyModel();
  }

  protected senderOf(id: string): RelaySender | undefined {
    return this.hooks.relayedFrom?.(id);
  }

  protected restarted(): void {
    this.refreshContext();
  }

  protected programLost(): void {
    this.mcpEmptyAsks = 0;
    this.contextBaseAsked = false;
  }

  protected abstract refreshContext(retry?: boolean): void;
  protected abstract refreshFreshInstructions(): Promise<void>;
  protected abstract requestModel(model: string): Promise<Record<string, unknown>>;
  protected abstract retellName(): void;
  protected abstract start(resume: StartArgs): Promise<boolean>;
  protected abstract syncGoal(latestPage?: boolean): Promise<void>;
}
