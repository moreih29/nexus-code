import { sameProfile } from "../profile-moves";
import type { ReplayResult } from "../tab-core";
import { CodexControllerHistory } from "./controller-history";
import {
  CodexReplyError,
  isSupportedCodex,
  log,
  RESUME_TIMEOUT_MS,
  requireThreadId,
  savedProfileConnection,
  startCodex,
  threadStartParams,
} from "./controller-support";
import { codexHistoryBusy } from "./history";
import { codexModelsOf, emptyCodexModel } from "./model";
import { type ContinuedCodexChoices, profileForkSettings } from "./profile-fork";

export abstract class CodexControllerStartup extends CodexControllerHistory {
  open(): Promise<void> {
    if (this.opening) return this.opening;
    this.opening = this.doOpen().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  protected async doOpen(): Promise<void> {
    if (this.startup.failed) {
      await this.start({});
      return;
    }
    this.flushNow();
    this.update((prev) => ({
      ...prev,
      phase: "starting",
      error: undefined,
      model: emptyCodexModel(),
    }));
    let replay: ReplayResult;
    try {
      replay = await this.replay();
    } catch (err) {
      this.update((prev) => ({ ...prev, phase: "failed", error: (err as Error).message }));
      return;
    }
    if (replay.found) {
      this.titled = this.titled || this.model.items.some((item) => item.kind === "user");
      this.update((prev) => ({
        ...prev,
        phase: replay.running ? "ready" : "ended",
        truncated: replay.truncated,
      }));
      this.showPicks();
      if (replay.running) {
        this.ready = Promise.resolve(this.model.threadId !== undefined);
        this.readRateLimits();
        if (!this.model.collaborationPresets) void this.availableCollaborationModes();
        this.scheduleSubagents();
        const threadId = this.model.threadId;
        if (replay.truncated && threadId && this.historyPaged() && !codexHistoryBusy(this.state))
          void this.loadHistory(threadId);
      }
      return;
    }
    await this.start({});
  }

  protected start(
    options: { resetLog?: boolean; connectionChanged?: boolean },
    catalogOnly = false,
    forkSettings?: ReturnType<typeof profileForkSettings>,
  ): Promise<boolean> {
    return this.startup.run(() => this.startProgram(options, catalogOnly, forkSettings));
  }

  protected async startProgram(
    options: { resetLog?: boolean; connectionChanged?: boolean },
    catalogOnly = false,
    forkSettings?: ReturnType<typeof profileForkSettings>,
  ): Promise<boolean> {
    if (this.disposed) return false;
    const { workspaceId, tabId, cwd, profileId } = this.target;
    const connection = savedProfileConnection(profileId);
    this.update((prev) => ({ ...prev, phase: "starting", error: undefined }));
    let result: Awaited<ReturnType<typeof startCodex>>;
    try {
      await this.startup.prepare();
      if (this.disposed) return false;
      result = await startCodex({
        workspaceId,
        tabId,
        cwd,
        ...options,
        ...(profileId ? { profileId } : {}),
      });
    } catch (err) {
      this.update((prev) => ({ ...prev, phase: "failed", error: (err as Error).message }));
      return false;
    }
    if (this.disposed) return false;
    if (!result.ok) {
      this.update((prev) => ({
        ...prev,
        phase: result.reason === "not-found" ? "not-found" : "failed",
        error: result.message,
      }));
      return false;
    }
    if (!isSupportedCodex(result.version)) {
      this.update((prev) => ({ ...prev, version: result.version }));
      return this.rejectStartup("old-version");
    }
    this.canonicalCwd = result.canonicalCwd;
    this.update((prev) => ({ ...prev, version: result.version }));
    if (result.attached) {
      if (options.resetLog || options.connectionChanged)
        return this.rejectStartup("Codex attached to the previous program");
      this.ready = this.handshaking ?? Promise.resolve(this.model.threadId !== undefined);
      this.startup.failed = false;
      this.update((prev) => ({ ...prev, phase: "ready" }));
      this.readRateLimits();
      void this.availableCollaborationModes();
      this.showPicks();
      return true;
    }
    if (options.connectionChanged) {
      const replacedCustomConnection =
        this.connection?.method === "custom" && connection?.method !== "custom";
      const picked = this.next.model;
      const validPick =
        connection?.method === "custom" && connection.models.some(({ id }) => id === picked);
      if (replacedCustomConnection || (picked && connection?.method === "custom" && !validPick)) {
        this.next = { mode: this.next.mode };
        this.hooks.onChosen?.({ model: undefined, effort: undefined });
      }
    }
    this.connection = connection;
    this.collaborationProbe = undefined;
    const introduced = this.introduce();
    this.introduced = introduced.then(
      () => true,
      () => false,
    );
    const handshake = (
      catalogOnly ? introduced : this.handshake(introduced, forkSettings, options.connectionChanged)
    )
      .then(
        async (threadId) => {
          if (this.disposed) return false;
          this.flushNow();
          if (this.model.process === "exited")
            return this.rejectStartup("Codex exited during startup");
          if (typeof threadId === "string" && this.model.threadId !== threadId) {
            this.patchModel({ threadId });
            this.rememberThread(threadId);
          }
          this.startup.failed = false;
          this.update((prev) => ({
            ...prev,
            phase: "ready",
            truncated: !options.resetLog && prev.truncated,
          }));
          if (!catalogOnly) this.showPicks();
          return true;
        },
        (error: Error) => this.rejectStartup(error.message),
      )
      .finally(() => {
        if (this.handshaking === handshake) this.handshaking = null;
      });
    this.handshaking = handshake;
    this.ready = handshake;
    return handshake;
  }

  protected async rejectStartup(message: string): Promise<false> {
    if (this.disposed) return false;
    log.warn(`Codex startup failed: ${message}`);
    this.limitsReadable = false;
    try {
      await this.startup.reject();
    } catch (error) {
      log.warn(`Codex startup cleanup failed: ${(error as Error).message}`);
    }
    this.flushNow();
    this.update((prev) => ({ ...prev, phase: "failed", error: message }));
    return false;
  }

  protected async introduce(): Promise<void> {
    await this.request("initialize", {
      clientInfo: { name: "nexus-code", title: "NexusCode", version: __APP_VERSION__ },
      capabilities: { experimentalApi: true },
    });
    await this.write({ method: "initialized" });
  }

  protected async handshake(
    introduced: Promise<void>,
    forkSettings?: ReturnType<typeof profileForkSettings>,
    connectionChanged?: boolean,
  ): Promise<string> {
    await introduced;
    void this.request("account/read", {}).catch(() => {});
    void this.request("model/list", {}).catch(() => {});
    void this.probeCollaborationModes();
    this.readRateLimits();
    const { cwd } = this.target;
    const threadId = this.model.threadId ?? this.target.threadId;
    const fork = this.target.fork;
    if (!threadId && fork) {
      try {
        const crossProfile = fork.profileId && !sameProfile(fork.profileId, this.target.profileId);
        const settings = crossProfile
          ? (forkSettings ?? (await this.resolveForkSettings({})))
          : undefined;
        const staged = await this.stage(fork);
        const forked = await this.forkThread(fork, settings);
        const copy = requireThreadId(forked);
        if (this.historyPaged()) await this.loadHistory(copy);
        this.readGoal(copy);
        this.titled = true;
        if (fork.title) {
          if (!this.resumingSelection) this.hooks.onTitle?.(fork.title);
          if (staged && copy) {
            void this.request("thread/name/set", { threadId: copy, name: fork.title }).catch(
              () => {},
            );
          }
        }
        return copy;
      } catch (err) {
        const message = (err as Error).message;
        log.warn(`thread ${fork.threadId} not forked: ${message}`);
        throw err;
      }
    }
    if (threadId) {
      let resumed: Record<string, unknown> | undefined;
      const paged = this.historyPaged();
      const shown = this.model.items.some((item) => item.kind !== "notice");
      try {
        const settings = connectionChanged ? await this.changedThreadSettings(threadId) : undefined;
        if (settings?.providerChanged) {
          const name = this.model.threadName;
          const choices = {
            model: this.next.model,
            effort: this.next.effort,
            readOnly: this.pickedPermissionMode === "readOnly",
          };
          const defaults = await this.resolveForkSettings(choices);
          const forked = await this.forkThread({ threadId }, defaults, {
            modelProvider: settings.modelProvider,
            excludeTurns: shown || paged,
          });
          const id = requireThreadId(forked);
          if (!shown && paged) await this.loadHistory(id);
          if (name) void this.request("thread/name/set", { threadId: id, name }).catch(() => {});
          this.readGoal(id);
          return id;
        }
        resumed = await this.request(
          "thread/resume",
          {
            threadId,
            cwd,
            excludeTurns: shown || paged,
            ...(settings?.model ? { model: settings.model } : {}),
          },
          RESUME_TIMEOUT_MS,
        );
      } catch (err) {
        if (!this.canReplaceEmptyThread(threadId, err)) throw err;
        log.info(`starting again after Codex discarded empty thread ${threadId}`);
      }
      if (resumed) {
        requireThreadId(resumed, threadId);
        this.markThreadUsed();
        if (!shown && paged) await this.loadHistory(threadId);
        this.readGoal(threadId);
        return threadId;
      }
    }
    this.emptyThread = requireThreadId(
      await this.request("thread/start", threadStartParams(this.target, this.next)),
    );
    return this.emptyThread;
  }

  protected async changedThreadSettings(threadId: string) {
    const { config } = await this.request("config/read", { cwd: this.target.cwd });
    const newConfig = config as { model_provider?: string; model?: string } | undefined;
    const modelProvider = newConfig?.model_provider ?? "openai";
    const model =
      this.next.model ??
      newConfig?.model ??
      codexModelsOf((await this.request("model/list", {})).data).find((option) => option.isDefault)
        ?.value;
    if (this.emptyThread === threadId) return { model, modelProvider, providerChanged: false };
    const source = await this.request("thread/read", { threadId, includeTurns: false });
    const thread = source.thread as { id?: string; modelProvider?: string } | undefined;
    if (thread?.id !== threadId || !thread.modelProvider) {
      throw new Error("Codex did not report the saved thread's model provider");
    }
    return { model, modelProvider, providerChanged: thread.modelProvider !== modelProvider };
  }

  protected canReplaceEmptyThread(threadId: string, error: unknown): boolean {
    return (
      !this.resumingSelection &&
      this.emptyThread === threadId &&
      !this.model.items.some((item) => item.kind !== "notice") &&
      error instanceof CodexReplyError &&
      error.message === `no rollout found for thread id ${threadId}`
    );
  }

  protected async resolveForkSettings(choices: ContinuedCodexChoices) {
    const defaults = await this.request("thread/start", { cwd: this.target.cwd, ephemeral: true });
    const id = (defaults.thread as { id?: unknown } | undefined)?.id;
    if (typeof id !== "string") throw new Error("Codex could not resolve the destination profile");
    try {
      const catalog =
        choices.model || choices.effort
          ? await this.request("model/list", {}).catch(() => undefined)
          : undefined;
      const models = codexModelsOf(catalog?.data);
      return profileForkSettings(defaults, choices, models);
    } finally {
      await this.request("thread/unsubscribe", { threadId: id }).catch(() => {});
    }
  }
}
