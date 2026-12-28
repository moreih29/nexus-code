import type { RelaySender } from "../../../../shared/chat/relay";
import { safeText } from "../../../../shared/log/limit";
import { redactLogSecrets } from "../../../../shared/log/redact-secrets";
import { FAILURE } from "../failure-text";
import { type ChatModel, isSaid } from "../model";
import type { ChatTabState } from "../store";
import { heldTab, holdUnread, type ReplayResult, ResyncRetry, replayTab } from "../tab-core";
import { ConnectionRestart } from "../transport/connection-restart";
import { ProgramStartup, stopChatProgram } from "../transport/program-startup";
import { AgentControllerBase } from "./base";
import type { AgentHooks, AgentTarget } from "./support";

export abstract class AgentControllerProgram<
  Target extends AgentTarget,
  Hooks extends AgentHooks<Model>,
  Model extends ChatModel,
> extends AgentControllerBase<Target, Hooks, Model> {
  protected opening: Promise<void> | null = null;

  protected shown: Promise<void> | null = null;

  protected readonly startup = new ProgramStartup(() =>
    stopChatProgram(this.target.workspaceId, this.target.tabId),
  );

  protected readonly connectionRestart = new ConnectionRestart(
    (profileId) => this.restartState(profileId),
    () => this.restartProgram(true),
    () => {
      this.restarted();
      this.sendNextQueued();
    },
    (error) =>
      this.log.warn(
        `${this.agentName} could not restart after a profile edit: ${this.logText(String(error))}`,
      ),
  );

  protected readonly resyncRetry = new ResyncRetry(
    () => !this.disposed && this.state.phase === "held",
    () => void this.resync(),
  );

  protected abstract emptyModel(): Model;
  protected abstract writing(): boolean;
  protected abstract startAgain(connectionChanged?: boolean): Promise<boolean>;
  protected abstract reopened(running: boolean, truncated: boolean): Promise<void>;
  protected abstract openSaved(): Promise<void>;
  protected abstract stateWithoutProgram(): ChatTabState | undefined;
  protected abstract keepForUndo(): () => Partial<Model>;

  protected restarted(): void {}

  protected resynced(_running: boolean): void {}

  protected whenStarted(): Promise<boolean> {
    return Promise.resolve(true);
  }

  protected shownSource(): unknown {
    return undefined;
  }

  protected senderOf(_id: string): RelaySender | undefined {
    return undefined;
  }

  get isOpening(): boolean {
    return this.opening !== null;
  }

  private logText(text: string): string {
    return safeText(text, 200, redactLogSecrets);
  }

  private restartState(profileId: string): "wait" | "ready" | "skip" {
    if (this.disposed || this.profileId !== profileId) return "skip";
    const { phase, queue } = this.state;
    const model = this.model;
    if (
      this.opening ||
      this.startup.pending ||
      this.changing ||
      this.writing() ||
      this.buffered.length ||
      phase === "held" ||
      model.running ||
      model.streaming !== null ||
      Object.values(model.tasks).some((task) => task.status === "running") ||
      queue.some((item) => item.status === "sending")
    )
      return "wait";
    return model.process === "running" ||
      ((phase === "ended" || phase === "failed") && this.conversationId())
      ? "ready"
      : "skip";
  }

  protected override stopParts(): void {
    this.connectionRestart.dispose();
    this.resyncRetry.stop();
  }

  open(): Promise<void> {
    if (this.opening) return this.opening;
    const shown = Promise.withResolvers<void>();
    this.shown = shown.promise;
    this.opening = this.doOpen(shown.resolve).finally(() => {
      this.opening = null;
      this.shown = null;
      shown.resolve();
    });
    return this.opening;
  }

  private async doOpen(shown: () => void): Promise<void> {
    if (this.startup.failed) {
      shown();
      await this.startAgain();
      return;
    }
    this.flushNow();
    this.update((prev) => ({
      ...prev,
      phase: "starting",
      error: undefined,
      model: this.emptyModel(),
    }));
    let replay: ReplayResult;
    try {
      replay = await this.replay();
    } catch (err) {
      this.update((prev) => ({ ...prev, phase: "failed", error: (err as Error).message }));
      return;
    }
    if (replay.found) {
      const truncated = replay.truncated === true;
      this.titled = this.titled || this.hasSaid();
      this.update((prev) => ({
        ...prev,
        phase: replay.running ? "ready" : "ended",
        truncated,
        model:
          replay.running && prev.model.process !== "running"
            ? { ...prev.model, process: "running" }
            : prev.model,
      }));
      await this.reopened(replay.running, truncated);
      shown();
      return;
    }
    await this.openSaved();
    shown();
    await this.startAgain();
  }

  protected replay(afterSeq?: number): Promise<ReplayResult> {
    return replayTab(
      {
        target: this.target,
        live: this.live,
        disposed: () => this.disposed,
        lastSeq: () => this.model.lastSeq,
        flushNow: () => this.flushNow(),
        keep: (lines) => this.buffered.push(...lines),
      },
      afterSeq,
    );
  }

  held(): void {
    this.update(heldTab);
  }

  protected hasSaid(): boolean {
    const { history, model } = this.state;
    return model.items.some(isSaid) || (history?.items.some(isSaid) ?? false);
  }

  protected holdUnread(): void {
    this.update((prev) => holdUnread(prev, (id) => this.senderOf(id)));
  }

  async resync(): Promise<void> {
    this.flushNow();
    const source = this.shownSource();
    let replay: ReplayResult;
    try {
      replay = await this.replay(this.model.lastSeq);
    } catch {
      this.resyncRetry.failed();
      return;
    }
    this.resyncRetry.settled();
    if (this.disposed || this.replacing || this.shownSource() !== source) return;
    if (replay.found) {
      if (!replay.running) this.holdUnread();
      this.update((prev) => ({ ...prev, phase: replay.running ? "ready" : "ended" }));
      this.sendNextQueued();
      this.resynced(replay.running);
      return;
    }
    const left = this.stateWithoutProgram();
    if (!left) return;
    this.programLost();
    this.update(() => ({ ...left, phase: "ended" }));
    this.rejectPending(FAILURE.programGone);
    this.sendNextQueued();
  }

  protected async ensureRunning(): Promise<boolean> {
    if (this.disposed || this.replacing) return false;
    const neverOpened = this.state.phase === "idle" && !this.startup.pending;
    const opening = this.opening ?? (neverOpened ? this.open() : null);
    if (opening) {
      await opening;
      if (this.state.phase === "failed") return false;
    }
    this.flushNow();
    const restart = this.connectionRestart.whenIdle();
    if (restart) return this.connectionRestart.wait(restart);
    if (this.startup.pending) return this.startup.pending;
    const { phase } = this.state;
    if (phase === "ready" && this.model.process === "running") return this.whenStarted();
    if (phase === "held" || phase === "not-found") return false;
    return (await this.startAgain()) && (await this.whenStarted());
  }

  protected async rejectStartup(message: string): Promise<false> {
    if (this.disposed) return false;
    this.log.warn(`${this.agentName} startup failed: ${this.logText(message)}`);
    this.programLost();
    try {
      await this.startup.reject();
    } catch (error) {
      this.log.warn(
        `${this.agentName} startup cleanup failed: ${this.logText((error as Error).message)}`,
      );
    }
    this.flushNow();
    this.update((prev) => ({ ...prev, phase: "failed", error: message }));
    return false;
  }

  async restart(): Promise<void> {
    this.refuseWhileChanging();
    await (this.connectionRestart.whenIdle() ?? this.restartProgram());
  }

  profileConnectionChanged(profileId: string): void {
    if (this.profileId === profileId) this.connectionRestart.request(profileId);
  }

  protected async stopProgram(): Promise<void> {
    if (this.model.process === "running")
      await stopChatProgram(this.target.workspaceId, this.target.tabId);
    this.flushNow();
  }

  protected async restartProgram(connectionChanged = false): Promise<boolean> {
    await this.stopProgram();
    return this.startAgain(connectionChanged);
  }

  protected async replaceConversation(
    change: (shown: number) => Promise<void>,
    checkTarget?: () => void,
    beforeStop?: () => Promise<void>,
  ): Promise<void> {
    if (
      this.disposed ||
      this.changing ||
      this.connectionRestart.active ||
      this.startup.pending ||
      this.state.queue.some((item) => item.status === "sending")
    )
      throw new Error(this.changingMessage());
    this.replacing = true;
    try {
      this.flushNow();
      checkTarget?.();
      if (beforeStop) {
        await beforeStop();
        this.flushNow();
        if (this.disposed) throw new Error(FAILURE.tabClosed);
        checkTarget?.();
      }
      const shown = this.model.items.length;
      await this.stopProgram();
      if (this.disposed) throw new Error(FAILURE.tabClosed);
      checkTarget?.();
      this.sandboxSessionId = crypto.randomUUID();
      const source = this.state;
      const model = this.model;
      const { target, titled } = this;
      const undo = this.keepForUndo();
      try {
        await change(shown);
      } catch (error) {
        this.target = target;
        this.titled = titled;
        const own = undo();
        this.startup.failed = true;
        this.update((prev) => ({
          ...source,
          historyPage: source.historyPage && { ...source.historyPage, loading: false },
          phase: "failed",
          error: (error as Error).message,
          model: {
            ...model,
            ...own,
            lastSeq: Math.max(model.lastSeq, prev.model.lastSeq),
            process: "exited",
            running: false,
            turn: null,
            permissions: [],
          },
        }));
        throw error;
      }
    } finally {
      this.replacing = false;
    }
  }
}
