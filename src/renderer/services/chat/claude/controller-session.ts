import i18next from "i18next";
import { isDefaultProfileId } from "../../../../shared/agent-profiles/profiles";
import { emptyModel, type UserItem } from "../model";
import { lastMessageId, sameProfile, withMove } from "../profile-moves";
import { stopChatProgram } from "../transport/program-startup";
import { ChatControllerProgram } from "./controller-program";

import { type ForkPoint, forkCut, log, rewindOf, type StartArgs } from "./controller-support";
import { joinHistory, modelBefore } from "./history";

export abstract class ChatControllerSession extends ChatControllerProgram {
  async rewind(
    item: UserItem,
    { files, draft = true }: { files: boolean; draft?: boolean },
  ): Promise<void> {
    const uuid = item.uuid;
    if (!uuid) throw new Error("the message has no uuid yet");
    const all = this.rewindHistory(uuid);
    const source = this.sessionId ?? this.target.fork?.sessionId;
    const clears = this.state.model.clears;
    const checkTarget = () => {
      if (
        (this.sessionId ?? this.target.fork?.sessionId) !== source ||
        this.state.model.clears !== clears
      )
        throw new Error(i18next.t("chat.rewind.message_unavailable"));
      if (this.state.model.running || this.writingUserMessage) throw new Error("a turn is running");
    };
    checkTarget();
    const fork = this.forkPoint(uuid, { before: true }) ?? undefined;
    const incomplete = this.earlierHistoryUnknown;
    if (files && !(await this.ensureRunning())) throw new Error("the program is not running");

    let restoredFiles = false;
    try {
      await this.changeSession(
        async () => {
          this.sessionId = undefined;
          this.target = { ...this.target, sessionId: undefined, fork };
          const kept = modelBefore(all, uuid);
          this.update((prev) => ({
            ...prev,
            history: kept.items.length > 0 ? kept : null,
            model: { ...emptyModel(), lastSeq: prev.model.lastSeq },
          }));
          if (incomplete && fork)
            await this.loadTranscript(fork.sessionId, forkCut(fork), this.forkProfile());
          await this.startChangedSession(this.startArgs());
          await this.rebuild();
          if (this.disposed) throw new Error("the tab closed");
        },
        checkTarget,
        files
          ? async () => {
              const result = rewindOf(
                await this.request("rewind_files", { user_message_id: uuid }),
              );
              if (!result.canRewind) throw new Error(result.error ?? "the files were not rewound");
              restoredFiles = true;
            }
          : undefined,
      );
    } catch (error) {
      if (restoredFiles) {
        throw new Error(
          i18next.t("chat.rewind.files_restored_only", { error: (error as Error).message }),
          {
            cause: error,
          },
        );
      }
      throw error;
    }
    const copy = this.target.fork;
    this.hooks.onTarget?.(
      copy ? { fork: copy } : this.sessionId ? { sessionId: this.sessionId } : {},
    );
    const name = this.pendingName ?? this.ownName;
    if (this.sessionId && name) void this.renameSession(name).catch(() => {});
    if (draft) {
      this.update((prev) => ({
        ...prev,
        draft: { text: item.text, images: item.images, nonce: Date.now() },
      }));
    }
  }

  async resumeSession(sessionId: string, profileId?: string, emptyOnly = false): Promise<void> {
    const checkTarget = () => {
      if (this.state.model.running) throw new Error("a turn is running");
      const same = profileId === undefined || sameProfile(profileId, this.target.profileId);
      if (emptyOnly) {
        if (!same)
          throw new Error("use a tab with the conversation's profile, or resume in a new tab");
        if (
          this.target.sessionId ||
          this.target.fork ||
          this.state.model.items.some(
            (item) => item.kind === "user" || item.kind === "assistant",
          ) ||
          this.state.queue.length > 0 ||
          this.transcriptPages
        )
          throw new Error("resume --tab requires an empty tab");
      } else if (this.state.queue.length > 0 && (this.sessionId !== sessionId || !same)) {
        throw new Error(i18next.t("chat.sessions.resume_queued"));
      }
    };
    await this.changeSession(async () => {
      const from =
        profileId !== undefined && !sameProfile(profileId, this.target.profileId)
          ? profileId
          : undefined;
      const fork: ForkPoint | undefined = from ? { sessionId, profileId: from } : undefined;
      this.sessionId = fork ? undefined : sessionId;
      this.sessionName = undefined;
      this.target = { ...this.target, sessionId: this.sessionId, fork, moves: undefined };
      this.titled = false;
      this.pendingName = undefined;
      this.named = false;
      this.update((prev) => ({
        ...prev,
        history: null,
        card: undefined,
        model: { ...emptyModel(), lastSeq: prev.model.lastSeq },
      }));
      await this.loadTranscript(sessionId, undefined, from);
      await this.startChangedSession(this.startArgs());
      this.publishSessionTarget();
      this.hooks.onMoves?.([]);
    }, checkTarget);
  }

  async switchProfile(profileId: string): Promise<void> {
    if (sameProfile(profileId, this.target.profileId)) return;
    await this.startOver(profileId);
  }

  async newSession(): Promise<void> {
    await this.startOver(this.profileId);
    this.hooks.onMoves?.([]);
  }

  private async startOver(profileId: string): Promise<void> {
    const switching = !sameProfile(profileId, this.target.profileId);
    await this.changeSession(async () => {
      this.sessionId = undefined;
      this.sessionName = undefined;
      this.target = {
        ...this.target,
        sessionId: undefined,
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
        model: { ...emptyModel(), lastSeq: prev.model.lastSeq },
      }));
      await this.startChangedSession({});
      if (switching) this.hooks.onProfile?.(profileId);
      this.hooks.onTitle?.(this.sessionName ?? "");
      this.publishSessionTarget();
    });
  }

  protected async changeSession(
    change: (shown: number) => Promise<void>,
    checkTarget?: () => void,
    beforeStop?: () => Promise<void>,
  ): Promise<void> {
    if (
      this.disposed ||
      this.changingSession ||
      this.connectionRestart.active ||
      this.startup.pending ||
      this.state.queue.some((item) => item.status === "sending")
    ) {
      throw new Error("Claude is changing the conversation");
    }
    this.changingSession = true;
    try {
      this.flushNow();
      checkTarget?.();
      if (beforeStop) {
        await beforeStop();
        this.flushNow();
        if (this.disposed) throw new Error("the tab closed");
        checkTarget?.();
      }
      const shown = this.state.model.items.length;
      if (this.state.model.process === "running") {
        await stopChatProgram(this.target.workspaceId, this.target.tabId);
      }
      this.flushNow();
      if (this.disposed) throw new Error("the tab closed");
      checkTarget?.();
      this.sandboxSessionId = crypto.randomUUID();
      const source = this.state;
      const transcriptSource = this.transcriptSource;
      const transcriptPages = this.transcriptPages;
      const earlierHistoryUnknown = this.earlierHistoryUnknown;
      const liveGoalChanged = this.liveGoalChanged;
      const target = this.target;
      const sessionId = this.sessionId;
      const sessionName = this.sessionName;
      const titled = this.titled;
      const pendingName = this.pendingName;
      const named = this.named;
      const lastMode = this.lastMode;
      this.resetTranscript();
      try {
        await change(shown);
      } catch (error) {
        this.resetTranscript();
        this.transcriptSource = transcriptSource && { ...transcriptSource };
        this.transcriptPages = transcriptPages;
        this.earlierHistoryUnknown = earlierHistoryUnknown;
        this.liveGoalChanged = liveGoalChanged;
        this.target = target;
        this.sessionId = sessionId;
        this.sessionName = sessionName;
        this.titled = titled;
        this.pendingName = pendingName;
        this.named = named;
        this.lastMode = lastMode;
        this.startup.failed = true;
        this.update((prev) => ({
          ...source,
          historyPage: source.historyPage && { ...source.historyPage, loading: false },
          phase: "failed",
          error: (error as Error).message,
          model: {
            ...source.model,
            lastSeq: Math.max(source.model.lastSeq, prev.model.lastSeq),
            process: "exited",
            running: false,
            turn: null,
            permissions: [],
          },
        }));
        throw error;
      }
    } finally {
      this.changingSession = false;
    }
  }

  protected async startChangedSession(args: StartArgs): Promise<void> {
    if (!(await this.start({ ...args, resetLog: true }))) {
      throw new Error(this.state.error ?? "Claude could not start the requested session");
    }
  }

  protected publishSessionTarget(): void {
    const fork = this.target.fork;
    if (fork) this.hooks.onTarget?.({ fork });
    else this.hooks.onTarget?.(this.sessionId ? { sessionId: this.sessionId } : {});
  }

  async continueInProfile(profileId: string): Promise<void> {
    if (sameProfile(profileId, this.target.profileId)) return;
    const pending = this.target.fork;
    const sessionId = this.sessionId ?? pending?.sessionId;
    if (!sessionId) {
      await this.switchProfile(profileId);
      return;
    }
    await this.completeTranscript();
    await this.changeSession(async (shown) => {
      const model = this.state.model;
      const items = model.items.filter(
        (item, i) => i < shown || !(item.kind === "notice" && item.code === "exited"),
      );
      const joined = joinHistory(this.state.history, { ...model, items });
      const all = { ...emptyModel(), items: joined.items, tools: joined.tools };
      const fork: ForkPoint =
        this.sessionId === undefined && pending
          ? { ...pending, profileId: pending.profileId ?? this.profileId }
          : { sessionId, profileId: this.profileId };
      const after = lastMessageId(all.items);
      const moves = after
        ? withMove(this.target.moves, { profileId, after, at: Date.now() })
        : [...(this.target.moves ?? [])];
      this.sessionId = undefined;
      this.sessionName = undefined;
      this.target = {
        ...this.target,
        sessionId: undefined,
        fork,
        profileId: isDefaultProfileId(profileId) ? undefined : profileId,
        moves,
      };
      this.update((prev) => ({
        ...prev,
        history: all.items.length > 0 ? all : null,
        queue: [],
        card: undefined,
        model: { ...emptyModel(), lastSeq: prev.model.lastSeq },
      }));
      await this.startChangedSession(this.startArgs());
      this.hooks.onProfile?.(profileId);
      this.publishSessionTarget();
      this.hooks.onMoves?.(moves);
    });
  }

  async renameSession(title: string): Promise<boolean> {
    const name = title.trim();
    if (!name) return false;
    this.named = true;
    const sessionId = this.state.model.sessionId ?? this.sessionId;
    if (!sessionId) {
      this.pendingName = name;
      return false;
    }
    this.pendingName = undefined;
    if (name === this.sessionName) return true;
    if (!(await this.ensureRunning()) || !this.supports("rename_session")) return false;
    await this.request("rename_session", {
      title: name,
      source: "host",
      session_id: sessionId,
    });
    return true;
  }

  keepName(title: string | undefined): void {
    this.ownName = title?.trim() || undefined;
  }

  protected retellName(): void {
    const sessionId = this.state.model.sessionId ?? this.sessionId;
    if (!this.ownName || !sessionId || !this.supports("rename_session")) return;
    void this.request("rename_session", {
      title: this.ownName,
      source: "host",
      session_id: sessionId,
    }).catch(() => {});
  }

  protected async rebuild(): Promise<void> {
    this.flushNow();
    this.update((prev) => ({ ...prev, model: emptyModel() }));
    try {
      await this.replay();
    } catch (err) {
      log.warn(`replay after a rewind failed: ${(err as Error).message}`);
    }
    this.flushNow();
  }
}
