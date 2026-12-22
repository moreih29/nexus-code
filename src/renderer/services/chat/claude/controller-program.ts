import i18next from "i18next";
import { safeText } from "../../../../shared/log/limit";
import { redactLogSecrets } from "../../../../shared/log/redact-secrets";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import type { ChatModel } from "../model";
import { stopChatProgram } from "../transport/program-startup";
import {
  type ForkPoint,
  log,
  profileArg,
  type RewindPreview,
  rewindOf,
  type StartArgs,
  savedProfileConnection,
  startChat,
} from "./controller-support";
import { ChatControllerTranscript } from "./controller-transcript";
import { joinHistory, uuidBefore } from "./history";
import { effortToApply, remoteAtStartup } from "./settings-defaults";
import { isSupportedClaude } from "./versions";

export abstract class ChatControllerProgram extends ChatControllerTranscript {
  protected copyReadAt = 0;

  protected start(resume: StartArgs): Promise<boolean> {
    return this.startup.run(() => this.startProgram(resume));
  }

  protected async startProgram(resume: StartArgs): Promise<boolean> {
    if (this.disposed) return false;
    const { workspaceId, tabId, cwd, profileId } = this.target;
    const connection = savedProfileConnection(profileId);
    const mode = this.lastMode;
    const picks = this.modePicks;
    this.update((prev) => ({ ...prev, phase: "starting", error: undefined }));
    let result: Awaited<ReturnType<typeof startChat>>;
    let launchInstructions: string | undefined;
    try {
      await this.startup.prepare();
      const args = await this.fromAnotherProfile(resume);
      if (this.disposed) return false;
      const instructions = this.hooks.instructions?.(resume.fork ? undefined : this.sessionId);
      launchInstructions =
        !resume.resume && instructions !== undefined
          ? this.hooks.mergedInstructions?.(this.target.profileId, instructions)
          : undefined;
      result = await startChat({
        workspaceId,
        tabId,
        cwd,
        ...args,
        ...profileArg(this.target.profileId),
        ...(instructions === undefined ? {} : { instructions }),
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
    if (!isSupportedClaude(result.version)) {
      this.update((prev) => ({ ...prev, version: result.version }));
      return this.rejectStartup("old-version");
    }
    this.update((prev) => ({ ...prev, version: result.version }));
    if ((resume.resetLog || resume.connectionChanged) && result.attached) {
      return this.rejectStartup("Claude attached to the previous program");
    }
    this.launchInstructions = result.attached ? undefined : launchInstructions;
    this.freshPromptSent = false;
    if (!result.attached) {
      const previousConnection = this.connection;
      this.connection = connection;
      let remote = false;
      let started: unknown;
      this.initPending = true;
      const initialized = this.request("initialize", {
        hooks: null,
        forwardSubagentText: true,
        ...(resume.resume ? { systemPromptSnapshot: false } : {}),
      })
        .then((init) => {
          remote = remoteAtStartup(init);
          started = init.current_permission_mode;
          return this.followSettings().catch((err: Error) =>
            log.warn(`settings' effort not applied: ${err.message}`),
          );
        })
        .then(() => {
          if (Object.keys(this.flags).length === 0) return;
          return this.request("apply_flag_settings", { settings: this.flags }).then(
            () => {},
            (err: Error) => log.warn(`tab settings not applied: ${err.message}`),
          );
        })
        .then(() => {
          const picked = this.chosenModel;
          if (!picked) return;
          const replacedCustomConnection =
            resume.connectionChanged &&
            previousConnection?.method === "custom" &&
            connection?.method !== "custom";
          if (
            picked !== "default" &&
            (replacedCustomConnection ||
              (connection?.method === "custom" &&
                !connection.models.some(({ id }) => id === picked)))
          ) {
            this.chosenModel = undefined;
            const effort = this.flags.effortLevel;
            this.hooks.onChosen?.(typeof effort === "string" ? { model: undefined, effort } : {});
            return;
          }
          return this.requestModel(picked).then(
            () => {},
            (err: Error) => log.warn(`picked model not applied: ${err.message}`),
          );
        })
        .then(() => {
          if (!mode || mode === started || this.modePicks !== picks) return;
          return this.request("set_permission_mode", { mode }).then(
            () => {},
            (err: Error) => log.warn(`mode ${mode} not given again: ${err.message}`),
          );
        })
        .then(() => {
          if (remote) {
            return this.request("remote_control", { enabled: true }).then(
              () => this.retellName(),
              (err: Error) => log.warn(`remote control not started: ${err.message}`),
            );
          }
        })
        .then(
          () => true,
          (err: Error) => this.rejectStartup(err.message),
        )
        .finally(() => {
          this.initPending = false;
        });
      this.initializing = initialized.then(() => undefined);
      if (!(await initialized)) return false;
    }
    if (this.disposed) return false;
    this.flushNow();
    if (this.state.model.process === "exited")
      return this.rejectStartup("Claude exited during startup");
    this.startup.failed = false;
    this.update((prev) => ({ ...prev, phase: "ready" }));
    return true;
  }

  protected async rejectStartup(message: string): Promise<false> {
    if (this.disposed) return false;
    log.warn(`Claude startup failed: ${safeText(message, 200, redactLogSecrets)}`);
    try {
      await this.startup.reject();
    } catch (error) {
      log.warn(`Claude startup cleanup failed: ${(error as Error).message}`);
    }
    this.flushNow();
    this.update((prev) => ({ ...prev, phase: "failed", error: message }));
    return false;
  }

  protected async fromAnotherProfile(resume: StartArgs): Promise<StartArgs> {
    const from = this.forkProfile();
    if (!resume.fork || !resume.resume || from === undefined) return resume;
    const file = unwrapIpcResult(
      await ipcCallResult("chat", "sessionFile", {
        workspaceId: this.target.workspaceId,
        sessionId: resume.resume,
        ...profileArg(from),
      }),
    );
    if (!file.found || !file.path) {
      throw new Error(`session ${resume.resume} is not in the profile that kept it`);
    }
    this.copyReadAt = Date.now();
    return { ...resume, resume: file.path };
  }

  protected async followSettings(): Promise<void> {
    if (!this.supports("get_settings")) return;
    const effort = effortToApply(await this.request("get_settings", {}).catch(() => null));
    if (effort && this.supports("apply_flag_settings")) {
      await this.request("apply_flag_settings", { settings: { effortLevel: effort } });
    }
  }

  async restart(): Promise<void> {
    if (this.changingSession) throw new Error("Claude is changing the conversation");
    await (this.connectionRestart.whenIdle() ?? this.restartProgram());
  }

  profileConnectionChanged(profileId: string): void {
    if (this.profileId === profileId) this.connectionRestart.request(profileId);
  }

  protected async restartProgram(connectionChanged = false): Promise<boolean> {
    const { workspaceId, tabId } = this.target;
    if (this.state.model.process === "running") {
      await stopChatProgram(workspaceId, tabId);
    }
    this.flushNow();
    return this.start({ ...this.startArgs(), ...(connectionChanged ? { connectionChanged } : {}) });
  }

  currentSession(): string | undefined {
    return this.sessionId;
  }

  get sandboxSession(): string | null {
    this.flushNow();
    return this.disposed || this.changingSession ? null : this.sandboxSessionId;
  }

  forkPoint(uuid: string, { before }: { before: boolean }): ForkPoint | null {
    const sessionId = this.sessionId ?? this.target.fork?.sessionId;
    if (!sessionId) return null;
    if (!before) return { sessionId, at: uuid };
    const at = uuidBefore(joinHistory(this.state.history, this.state.model), uuid);
    if (!at && this.earlierHistoryUnknown) {
      throw new Error("Read earlier messages before using this point");
    }
    return at ? { sessionId, at } : null;
  }

  unverifiedHistoryStart(): string | undefined {
    if (!this.earlierHistoryUnknown) return;
    const { history, model } = this.state;
    for (const items of [history?.items ?? [], model.items]) {
      for (const item of items) {
        if ((item.kind === "user" || item.kind === "assistant") && item.uuid) return item.uuid;
      }
    }
  }

  protected rewindHistory(uuid: string): ChatModel {
    this.flushNow();
    const all = joinHistory(this.state.history, this.state.model);
    if (
      !all.items.some(
        (item) => item.kind === "user" && item.state === "taken" && item.uuid === uuid,
      )
    )
      throw new Error(i18next.t("chat.rewind.message_unavailable"));
    return all;
  }

  async previewRewind(uuid: string): Promise<RewindPreview> {
    this.rewindHistory(uuid);
    this.forkPoint(uuid, { before: true });
    if (!(await this.ensureRunning())) throw new Error("the program is not running");
    return rewindOf(await this.request("rewind_files", { user_message_id: uuid, dry_run: true }));
  }
}
