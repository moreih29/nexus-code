import type { ChatChosen } from "../../../../shared/types/layout";
import type { QueuedMessage } from "../transport/queue";
import {
  CODEX_CONFIG_PROFILE_KEY,
  CodexConfigRefusal,
  type CodexConfigSet,
  codexConfigEdits,
  codexConfigSnapshot,
  codexConfigWrites,
} from "./config";
import { CodexReplyError, MODE_SETTINGS, picksOf } from "./controller-support";
import { CodexControllerTurn } from "./controller-turn";
import { codexServerVersion } from "./history";
import { type CodexMode, type CodexModel, codexModelsOf, modeOf } from "./model";

export abstract class CodexControllerSettings extends CodexControllerTurn {
  protected override refused(error: unknown): boolean {
    return error instanceof CodexReplyError || super.refused(error);
  }

  protected async deliver(item: QueuedMessage): Promise<QueuedMessage | undefined> {
    const offset = this.model.logSeqOffset;
    const { from, id } = item;
    const held = await this.sendMessage(item.text, item.images, { from, id, queued: item });
    if (!held) return undefined;
    if (held.afterTurn) return { ...item, afterTool: undefined };
    if (item.afterTool !== undefined && offset !== this.model.logSeqOffset)
      return { ...item, afterTool: 0 };
    return item;
  }

  protected canSendQueued(item: QueuedMessage): boolean {
    if (this.startingTurn) return false;
    const { running, turnId, toolCompletedSeq, permissions, interrupting } = this.model;
    if (!running) return true;
    return (
      turnId !== undefined &&
      turnId !== this.deferToolSendsForTurn &&
      turnId !== this.stoppingTurn &&
      !interrupting &&
      permissions.length === 0 &&
      item.afterTool !== undefined &&
      toolCompletedSeq !== undefined &&
      toolCompletedSeq > item.afterTool
    );
  }

  protected sawQueuedMessage(id: string): boolean {
    const clientId =
      this.state.queue.find((item) => item.id === id)?.clientUserMessageId ?? `peer-${id}`;
    return this.tookMessage(clientId);
  }

  protected tookMessage(clientId: string): boolean {
    return this.model.items.some(
      (item) => item.kind === "user" && item.key === `u-${clientId}` && item.state === "taken",
    );
  }

  async interrupt(): Promise<unknown> {
    this.flushNow();
    const threadId = this.model.threadId;
    if (!this.model.turnId && this.startingTurn) {
      await this.startingTurn;
      this.flushNow();
    }
    const { turnId, running } = this.model;
    if (!threadId || threadId !== this.model.threadId || !turnId || !running) {
      throw new Error("Codex has no running turn to interrupt");
    }
    this.stoppingTurn = turnId;
    const { reply, key } = this.requestWithWrite("turn/interrupt", { threadId, turnId });
    try {
      return await reply;
    } catch (error) {
      this.flushNow();
      this.clearInterrupt(key);
      throw error;
    } finally {
      if (this.stoppingTurn === turnId) this.stoppingTurn = undefined;
      this.flushNow();
      this.sendNextQueued();
    }
  }

  async setPermissionMode(mode: string): Promise<unknown> {
    if (!(mode in MODE_SETTINGS)) throw new Error(`unknown mode ${mode}`);
    this.pickedPermissionMode = mode as CodexMode;
    this.next = { ...this.next, mode: this.pickedPermissionMode };
    this.patchModel({ permissionMode: mode });
    return undefined;
  }

  async setModel(model: string): Promise<unknown> {
    this.next = { ...this.next, model };
    this.patchModel({ model });
    this.hooks.onChosen?.({ model });
    return undefined;
  }

  async setEffort(level: string): Promise<unknown> {
    this.next = { ...this.next, effort: level };
    this.patchModel({ effort: level });
    this.hooks.onChosen?.({ effort: level });
    return undefined;
  }

  inheritedInstructions(): { instructions?: string } {
    const instructions = this.hooks.instructions?.(this.currentThread());
    return instructions ? { instructions } : {};
  }

  inheritedChoice(): ChatChosen | undefined {
    const { model, effort } = { ...picksOf(this.model), ...this.next };
    return model || effort
      ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
      : undefined;
  }

  protected showPicks(): void {
    const { model, effort } = this.next;
    if (!model && !effort) return;
    this.flushNow();
    this.patchModel({ ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
  }

  protected async configSnapshot(remote: boolean) {
    if (!(await this.ensureRunning())) throw new Error("Codex is not running");
    this.flushNow();
    const models = this.model.init?.models;
    const [result, requirements, catalog] = await Promise.all([
      this.request("config/read", { cwd: this.target.cwd, includeLayers: true }),
      this.request("configRequirements/read", {}).catch((error: Error & { code?: number }) => {
        if (
          error.code === -32601 ||
          (error.code === -32600 &&
            error.message.includes("unknown variant `configRequirements/read`"))
        )
          return undefined;
        throw error;
      }),
      models ?? this.request("model/list", {}).then((result) => codexModelsOf(result.data)),
    ]);
    return codexConfigSnapshot(
      result,
      requirements,
      catalog,
      remote,
      this.model.model,
      codexServerVersion(this.model, this.state.version),
    );
  }

  async cliSandbox() {
    this.flushNow();
    if (this.state.phase !== "ready" || this.model.process !== "running") return null;
    const ready = this.ready;
    let current = this.model.sandboxMode;
    if (current === undefined) {
      const { config } = await this.request("config/read", { cwd: this.target.cwd });
      const effective = config as { sandbox_mode?: unknown; default_permissions?: unknown } | null;
      this.flushNow();
      if (this.ready !== ready || this.model.process !== "running") return null;
      current = this.model.sandboxMode;
      if (current === undefined && effective?.default_permissions == null) {
        current = modeOf(effective?.sandbox_mode);
      }
    }
    return {
      agent: "codex" as const,
      current: current ?? undefined,
      next: this.pickedPermissionMode ?? current ?? undefined,
      running: this.model.running,
    };
  }

  async readDefaults(remote = false) {
    const profileId = this.profileId;
    const { shown } = await this.configSnapshot(remote);
    if (profileId !== this.profileId) throw new CodexConfigRefusal("The Codex profile changed");
    shown.keys.push({
      key: CODEX_CONFIG_PROFILE_KEY,
      group: "other",
      kind: "choice",
      options: [],
      value: profileId,
    });
    return shown;
  }

  async saveDefaults(set: CodexConfigSet, remote = false): Promise<void> {
    const profileId = this.profileId;
    const { [CODEX_CONFIG_PROFILE_KEY]: expectedProfileId, ...changes } = set.changes;
    if (expectedProfileId !== undefined && expectedProfileId !== profileId) {
      throw new CodexConfigRefusal(
        "The Codex profile changed. Reopen the defaults for this profile.",
      );
    }
    const snapshot = await this.configSnapshot(remote);
    if (profileId !== this.profileId) {
      throw new CodexConfigRefusal("The Codex profile changed while reading defaults");
    }
    const edits = codexConfigEdits({ ...set, changes }, snapshot, remote);
    if (!edits.length) return;
    let version = snapshot.version;
    for (const write of codexConfigWrites(edits)) {
      const result = await this.request("config/batchWrite", {
        edits: write.edits,
        ...(write.reload ? { reloadUserConfig: true } : {}),
        ...(snapshot.filePath ? { filePath: snapshot.filePath } : {}),
        ...(version ? { expectedVersion: version } : {}),
      });
      if (result.status === "okOverridden") {
        throw new Error(
          "Codex saved the defaults, but another config layer overrides a saved value",
        );
      }
      if (result.status !== "ok") throw new Error("Codex did not confirm the config write");
      version = typeof result.version === "string" ? result.version : undefined;
    }
    if (profileId !== this.profileId) return;
    for (const { keyPath, value } of edits) {
      if (typeof value !== "string") continue;
      if (keyPath === "model") await this.setModel(value);
      if (keyPath === "model_reasoning_effort") await this.setEffort(value);
    }
  }

  markCompactAsked(asked: boolean): void {
    if (asked) this.update((prev) => ({ ...prev, compactAskedAt: Date.now() }));
    else {
      this.flushNow();
      this.update(({ compactAskedAt: _asked, ...prev }) => prev);
    }
  }

  protected patchModel(patch: Partial<CodexModel>): void {
    this.update((prev) => ({ ...prev, model: { ...prev.model, ...patch } }));
  }
}
