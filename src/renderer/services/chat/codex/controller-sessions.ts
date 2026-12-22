import { defaultProfileId, isDefaultProfileId } from "../../../../shared/agent-profiles/profiles";
import { forgetPlanWait, wantPlanUsage } from "../plan-usage";
import { lastMessageId, sameProfile, withMove } from "../profile-moves";
import type { CommandCard } from "../store";
import { stopChatProgram } from "../transport/program-startup";
import { type CodexCollaborationMode, collaborationPresetsOf } from "./collaboration";
import { type CodexMcpServer, mcpServersOf } from "./commands";
import { CodexController } from "./controller";
import { nextId, picksOf } from "./controller-support";
import { CodexControllerThreads } from "./controller-threads";
import { readCodexThread } from "./history";
import { type CodexModel, emptyCodexModel, nextThreadModel } from "./model";

export abstract class CodexControllerSessions extends CodexControllerThreads {
  protected async readThreadWhole(threadId: string): Promise<unknown> {
    const thread = await readCodexThread(
      (method, params) => this.request(method, params),
      threadId,
    );
    return thread ? { thread } : null;
  }

  async resumeThread(
    threadId: string,
    title: string,
    profileId = this.profileId,
    emptyOnly = false,
  ): Promise<void> {
    const checkTarget = emptyOnly
      ? () => {
          if (profileId !== undefined && !sameProfile(profileId, this.target.profileId))
            throw new Error("use a tab with the conversation's profile, or resume in a new tab");
          if (
            this.model.items.some((item) => item.kind === "user" || item.kind === "assistant") ||
            this.state.queue.length > 0 ||
            (this.target.threadId && this.target.threadId !== this.emptyThread)
          )
            throw new Error("resume --tab requires an empty tab");
        }
      : undefined;
    this.requireHistoryIdle();
    await this.changeThread(async () => {
      const switching = !sameProfile(profileId, this.target.profileId);
      if (switching) {
        this.next = {};
        this.pickedPermissionMode = undefined;
      }
      this.target = {
        ...this.target,
        threadId,
        fork: undefined,
        moves: undefined,
        profileId: isDefaultProfileId(profileId) ? undefined : profileId,
      };
      this.titled = true;
      this.update((prev) => ({
        ...prev,
        history: null,
        queue: [],
        card: undefined,
        model: switching
          ? { ...emptyCodexModel(), lastSeq: this.model.lastSeq }
          : nextThreadModel(this.model),
      }));
      if (!(await this.start({ resetLog: true }))) {
        throw new Error(this.state.error ?? "Codex could not resume this thread");
      }
      if (switching) {
        this.hooks.onProfile?.(profileId);
        this.hooks.onChosen?.({});
      }
      this.hooks.onThread?.(threadId, this.emptyThread === threadId);
      this.hooks.onMoves?.([]);
      this.hooks.onTitle?.(this.model.threadName ?? title);
    }, checkTarget);
  }

  async newThread(): Promise<void> {
    await this.changeThread(
      async () => {
        const picks = { ...picksOf(this.model), ...this.next };
        this.next = picks;
        this.target = { ...this.target, threadId: undefined, fork: undefined, moves: undefined };
        this.titled = false;
        this.update((prev) => ({
          ...prev,
          history: null,
          queue: [],
          card: undefined,
          model: {
            ...nextThreadModel(this.model),
            model: picks.model,
            effort: picks.effort,
            permissionMode: picks.mode,
          },
        }));
        if (!(await this.start({ resetLog: true }))) {
          throw new Error(this.state.error ?? "Codex is not running");
        }
        const threadId = this.currentThread();
        if (threadId) this.hooks.onThread?.(threadId, this.emptyThread === threadId);
        this.hooks.onMoves?.([]);
        this.hooks.onTitle?.(this.model.threadName ?? "");
      },
      () => {
        if (this.model.running) throw new Error("a turn is running");
      },
    );
  }

  async switchProfile(profileId: string): Promise<void> {
    if (this.rewinding || this.resumingSelection)
      throw new Error("Codex is changing the conversation");
    if (sameProfile(profileId, this.target.profileId)) return;
    await this.changeThread(async () => {
      this.next = {};
      this.pickedPermissionMode = undefined;
      this.target = {
        ...this.target,
        threadId: undefined,
        fork: undefined,
        profileId: isDefaultProfileId(profileId) ? undefined : profileId,
        moves: undefined,
      };
      this.titled = false;
      this.update((prev) => ({
        ...prev,
        history: null,
        queue: [],
        card: undefined,
        model: { ...emptyCodexModel(), lastSeq: this.model.lastSeq },
      }));
      if (!(await this.start({ resetLog: true }))) {
        throw new Error(this.state.error ?? "Codex could not switch profiles");
      }
      this.hooks.onProfile?.(profileId);
      const threadId = this.currentThread();
      if (threadId) this.hooks.onThread?.(threadId, this.emptyThread === threadId);
      this.hooks.onTitle?.(this.model.threadName ?? "");
    });
  }

  protected async changeThread(
    change: () => Promise<void>,
    checkTarget?: () => void,
  ): Promise<void> {
    if (
      this.disposed ||
      this.rewinding ||
      this.resumingSelection ||
      this.connectionRestart.active ||
      this.startup.pending ||
      this.startingTurn ||
      this.state.queue.some((item) => item.status === "sending")
    ) {
      throw new Error("Codex is changing the conversation");
    }
    const settled = Promise.withResolvers<void>();
    this.threadChange = settled.promise;
    this.resumingSelection = true;
    try {
      this.flushNow();
      checkTarget?.();
      if (this.model.process === "running") {
        await stopChatProgram(this.target.workspaceId, this.target.tabId);
      }
      this.flushNow();
      if (this.disposed) throw new Error("the tab closed");
      checkTarget?.();
      this.sandboxSessionId = crypto.randomUUID();
      const source = this.state;
      const sourceModel = this.model;
      const target = this.target;
      const next = this.next;
      const permissionMode = this.pickedPermissionMode;
      const titled = this.titled;
      const emptyThread = this.emptyThread;
      try {
        await change();
      } catch (error) {
        this.target = target;
        this.next = next;
        this.pickedPermissionMode = permissionMode;
        this.titled = titled;
        this.emptyThread = emptyThread;
        this.startup.failed = true;
        this.update((prev) => ({
          ...source,
          phase: "failed",
          error: (error as Error).message,
          model: {
            ...sourceModel,
            lastSeq: Math.max(sourceModel.lastSeq, prev.model.lastSeq),
            process: "exited",
            running: false,
            turn: null,
            turnId: undefined,
            permissions: [],
          } satisfies CodexModel,
        }));
        throw error;
      }
    } finally {
      this.resumingSelection = false;
      settled.resolve();
    }
  }

  async continueInProfile(profileId: string): Promise<void> {
    if (this.rewinding || this.resumingSelection)
      throw new Error("Codex is changing the conversation");
    if (sameProfile(profileId, this.target.profileId)) return;
    this.flushNow();
    const threadId = this.currentThread();
    if (!threadId || (this.model.process === "running" && this.model.items.length === 0)) {
      await this.switchProfile(profileId);
      return;
    }
    const { workspaceId, cwd } = this.target;
    const sourceProfile = this.profileId;
    const forkSettings = await CodexController.destinationForkSettings(
      { workspaceId, cwd, profileId },
      {
        model: this.next.model,
        effort: this.next.effort,
        readOnly: this.pickedPermissionMode === "readOnly",
      },
    );
    if (sourceProfile !== this.profileId || threadId !== this.currentThread()) {
      throw new Error("The Codex source thread changed while resolving the destination profile");
    }
    await this.changeThread(async () => {
      const after = lastMessageId(this.model.items.filter((item) => item.kind === "assistant"));
      const moves = after
        ? withMove(this.target.moves, { profileId, after, at: Date.now() })
        : [...(this.target.moves ?? [])];
      this.next = {};
      this.pickedPermissionMode = undefined;
      const title = this.model.threadName;
      this.target = {
        ...this.target,
        threadId: undefined,
        fork: {
          threadId,
          ...(title ? { title } : {}),
          profileId: this.target.profileId ?? defaultProfileId("codex"),
        },
        profileId: isDefaultProfileId(profileId) ? undefined : profileId,
        moves,
      };
      this.update((prev) => ({
        ...prev,
        history: null,
        queue: [],
        card: undefined,
        model: { ...emptyCodexModel(), lastSeq: this.model.lastSeq },
      }));
      const copiedAt = Date.now();
      if (!(await this.start({ resetLog: true }, false, forkSettings))) {
        throw new Error(this.state.error ?? "Codex could not continue in the destination profile");
      }
      this.hooks.onProfile?.(profileId);
      const copy = this.currentThread();
      if (copy) {
        this.hooks.onThread?.(copy);
        this.hooks.onCopied?.(threadId, copy, copiedAt);
      }
      if (title) this.hooks.onTitle?.(title);
      this.hooks.onMoves?.(moves);
    });
  }

  async ask(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    if (this.rewinding || this.resumingSelection)
      throw new Error("Codex is changing the conversation");
    if (!(await this.ensureRunning())) throw new Error("Codex is not running");
    if (this.rewinding || this.resumingSelection)
      throw new Error("Codex is changing the conversation");
    return this.request(method, params);
  }

  async listMcpServers(): Promise<CodexMcpServer[]> {
    if (!(await this.ensureRunning())) throw new Error("Codex is not running");
    this.flushNow();
    const threadId = this.currentThread();
    const request = {};
    this.mcpRead = request;
    const ready = this.ready;
    const servers: CodexMcpServer[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const result = await this.request("mcpServerStatus/list", {
        detail: "toolsAndAuthOnly",
        ...(threadId ? { threadId } : {}),
        ...(cursor ? { cursor } : {}),
      });
      servers.push(...mcpServersOf(result));
      cursor =
        typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (cursor && seen.has(cursor)) throw new Error("Codex returned a repeated MCP cursor");
      if (cursor) seen.add(cursor);
    } while (cursor);
    this.flushNow();
    if (
      this.mcpRead === request &&
      this.ready === ready &&
      this.currentThread() === threadId &&
      this.model.process === "running"
    ) {
      this.patchModel({ mcpServers: servers });
    }
    return servers;
  }

  async setServiceTier(threadId: string, serviceTier: string): Promise<void> {
    const { model, effort } = this.next;
    await this.ask("thread/settings/update", {
      threadId,
      serviceTier,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    });
    if (this.currentThread() === threadId) this.patchModel({ serviceTier });
  }

  protected probeCollaborationModes() {
    this.collaborationProbe ??= this.request("collaborationMode/list", {}, 5_000).then(
      (result) => collaborationPresetsOf(result.data),
      () => collaborationPresetsOf(undefined),
    );
    return this.collaborationProbe;
  }

  async availableCollaborationModes() {
    if (!(await this.introduced)) return false;
    const presets = await this.probeCollaborationModes();
    this.flushNow();
    return !!presets.plan && !!presets.default;
  }

  async setCollaborationMode(mode: CodexCollaborationMode): Promise<void> {
    if (this.collaborationChange) throw new Error("Codex is already changing collaboration mode");
    const change = this.changeCollaborationMode(mode);
    this.collaborationChange = change;
    try {
      await change;
    } finally {
      this.collaborationChange = undefined;
    }
  }

  protected async changeCollaborationMode(mode: CodexCollaborationMode): Promise<void> {
    await this.prepareSend();
    if (!(await this.availableCollaborationModes())) {
      throw new Error("This Codex server does not offer Plan and Default modes");
    }
    const threadId = this.currentThread();
    const ready = this.ready;
    if (!threadId) throw new Error("Codex has no thread");
    if (this.model.collaborationMode === mode) return;
    const result = await this.request("config/read", { cwd: this.target.cwd });
    if (this.ready !== ready || this.currentThread() !== threadId) {
      throw new Error("The Codex thread changed");
    }
    const config = result.config as Record<string, unknown> | undefined;
    const { model, collaborationPresets, collaborationSettings } = this.model;
    if (!model) throw new Error("Codex did not tell this thread's model");
    const previous = collaborationSettings?.[mode];
    const configEffort =
      mode === "plan" ? config?.plan_mode_reasoning_effort : config?.model_reasoning_effort;
    const configured = typeof configEffort === "string" ? configEffort : undefined;
    const fallback = previous
      ? previous.reasoning_effort
      : (configured ?? collaborationPresets?.[mode]?.effort ?? null);
    const effort = this.next.effort ?? (mode === "plan" ? configured : undefined) ?? fallback;
    await this.request("thread/settings/update", {
      threadId,
      collaborationMode: {
        mode,
        settings: {
          model,
          reasoning_effort: effort,
          developer_instructions:
            config?.include_collaboration_mode_instructions === false
              ? ""
              : (previous?.developer_instructions ?? null),
        },
      },
    });
    this.flushNow();
    if (this.ready !== ready || this.currentThread() !== threadId) {
      throw new Error("The Codex thread changed");
    }
    this.showPicks();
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

  currentThread(): string | undefined {
    return this.model.threadId ?? this.target.threadId;
  }

  get sandboxSession(): string | null {
    this.flushNow();
    return this.disposed || this.resumingSelection || this.rewinding ? null : this.sandboxSessionId;
  }

  protected rememberThread(threadId: string): void {
    if (threadId === this.target.threadId) return;
    if (this.target.threadId && !this.resumingSelection)
      this.sandboxSessionId = crypto.randomUUID();
    this.target = { ...this.target, threadId, fork: undefined };
    if (!this.resumingSelection) this.hooks.onThread?.(threadId, this.emptyThread === threadId);
  }

  async refreshAccount(): Promise<void> {
    if (!(await this.ensureRunning())) return;
    await this.request("account/read", {}).catch(() => {});
    forgetPlanWait(this.usageKey());
    this.readRateLimits();
  }

  protected readRateLimits(): void {
    this.limitsReadable = true;
    void wantPlanUsage(this.usageKey());
  }
}
