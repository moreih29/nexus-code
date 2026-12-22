import { defaultProfileId } from "../../../../shared/agent-profiles/profiles";
import type { CodexFork } from "../../../../shared/types/layout";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import { readOpenHistories, removeConversationAttachments } from "../attach-retention";
import type { RewindPreview } from "../claude/controller";
import type { AssistantItem, ChatItem, UserItem } from "../model";
import { sameProfile } from "../profile-moves";
import type { ListedSession } from "../sessions";
import { stopChatProgram } from "../transport/program-startup";
import { CodexControllerStartup } from "./controller-startup";
import {
  CodexForkedHistoryError,
  CodexReplyError,
  type CodexTabTarget,
  FORKED_HISTORY_REFUSAL,
  log,
  RESUME_TIMEOUT_MS,
  THREAD_LIST_LIMIT,
  THREAD_LIST_PAGES,
  threadsOf,
} from "./controller-support";
import {
  appendCodexForkPage,
  codexForkPrefix,
  codexForkSourceStatus,
  codexHistoryAvailable,
  codexHistoryBusy,
  codexServerVersion,
  emptyCodexForkPages,
  validCodexFork,
} from "./history";
import { codexThreadItems } from "./model";
import { matchesProfileForkSettings, type profileForkSettings } from "./profile-fork";

export abstract class CodexControllerThreads extends CodexControllerStartup {
  protected async forkThread(
    fork: CodexFork,
    settings?: ReturnType<typeof profileForkSettings>,
    connection?: { modelProvider: string; excludeTurns: boolean },
  ): Promise<Record<string, unknown>> {
    const { threadId, beforeTurnId, lastTurnId } = fork;
    if (
      (beforeTurnId || lastTurnId) &&
      !codexHistoryAvailable(codexServerVersion(this.model, this.state.version))
    ) {
      throw new Error("This Codex version cannot fork at a turn boundary");
    }
    let expected: string[] | undefined;
    if (beforeTurnId || lastTurnId) {
      expected = await this.readForkPrefix(fork);
      this.flushNow();
      if (threadId === this.model.threadId && codexHistoryBusy(this.state)) {
        throw new Error("The source Codex thread is busy");
      }
    }
    const own = this.model.threadId;
    const params = {
      threadId,
      cwd: this.target.cwd,
      ...settings,
      ...connection,
      excludeTurns: true,
      ...(beforeTurnId ? { beforeTurnId, deferGoalContinuation: true } : {}),
      ...(lastTurnId ? { lastTurnId, deferGoalContinuation: true } : {}),
    };
    const result = await this.request("thread/fork", params, RESUME_TIMEOUT_MS);
    const excluded = params.excludeTurns === true;
    const copy = result.thread as { id?: unknown; forkedFromId?: unknown } | undefined;
    const permissionsMatch = matchesProfileForkSettings(params, result);
    const providerMatches = !connection || result.modelProvider === connection.modelProvider;
    let historyMatches = validCodexFork(fork, result, excluded, expected);
    if (historyMatches && excluded && expected && typeof copy?.id === "string") {
      const turns = await this.readTurnIds(copy.id).catch(() => undefined);
      historyMatches =
        turns?.length === expected.length && expected.every((id, i) => turns[i] === id);
    }
    if (!permissionsMatch || !providerMatches || !historyMatches) {
      if (typeof copy?.id === "string" && copy.id !== threadId && copy.forkedFromId === threadId) {
        await this.request("thread/delete", { threadId: copy.id }).catch(() => {});
        this.flushNow();
        if (excluded && this.model.threadId === copy.id) await this.leaveRefusedFork(own);
      }
      throw new Error(
        !permissionsMatch
          ? "Codex did not apply the destination profile's permissions"
          : !providerMatches
            ? "Codex did not apply the destination profile's model provider"
            : "Codex returned an unexpected fork history",
      );
    }
    return result;
  }

  private async leaveRefusedFork(previous: string | undefined): Promise<void> {
    if (!previous) {
      this.patchModel({ threadId: undefined });
      return;
    }
    await this.request(
      "thread/resume",
      { threadId: previous, cwd: this.target.cwd, excludeTurns: true },
      RESUME_TIMEOUT_MS,
    ).catch(() => {});
    await this.loadHistory(previous);
  }

  protected async readForkPrefix(fork: CodexFork): Promise<string[]> {
    const { threadId } = fork;
    const source = await this.request("thread/read", { threadId, includeTurns: false });
    const status = codexForkSourceStatus(threadId, source);
    if (status === "active") throw new Error("The source Codex thread is busy");
    if (!status) throw new Error("Codex could not verify the source thread");

    let pages = emptyCodexForkPages();
    while (pages.nextCursor !== null) {
      const cursor = pages.nextCursor;
      const result = await this.request("thread/turns/list", {
        threadId,
        sortDirection: "asc",
        itemsView: "notLoaded",
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      const page = appendCodexForkPage(pages, cursor, result);
      if (!page) break;
      const expected = codexForkPrefix(fork, page.turns);
      if (expected) return expected;
      pages = page;
    }
    throw new Error("Codex could not verify the source turn");
  }

  protected requireHistoryIdle(): void {
    this.flushNow();
    if (
      this.rewinding ||
      this.resumingSelection ||
      this.startingTurn ||
      codexHistoryBusy(this.state)
    ) {
      throw new Error("Wait for the current turn, approvals and queued messages to finish");
    }
  }

  get profileId(): string {
    return this.target.profileId ?? defaultProfileId("codex");
  }

  forkPoint(item?: UserItem | AssistantItem): CodexFork {
    this.requireHistoryIdle();
    const threadId = this.currentThread();
    if (!threadId || this.model.items.length === 0) throw new Error("Codex has no history to fork");
    if (!item) return { threadId };
    if (!codexHistoryAvailable(codexServerVersion(this.model, this.state.version))) {
      throw new Error("This Codex version cannot fork at a turn boundary");
    }
    const current = this.model.items.find((each) => each.key === item.key);
    if (current?.kind === "user" && current.forkable && current.turnId) {
      return { threadId, beforeTurnId: current.turnId };
    }
    if (current?.kind === "assistant" && current.forkable) {
      return { threadId, lastTurnId: current.messageId };
    }
    throw new Error("This message is not at a Codex turn boundary");
  }

  async previewRewind(itemKey: string): Promise<RewindPreview> {
    const item = this.model.items.find((each) => each.key === itemKey);
    if (item?.kind !== "user" || !item.rewindable) {
      throw new Error("This message is not at the start of a Codex turn");
    }
    this.forkPoint(item);
    return { canRewind: false, filesChanged: [], insertions: 0, deletions: 0 };
  }

  async rewind(item: UserItem, options: { files: boolean; draft?: boolean }): Promise<void> {
    if (options.files) throw new Error("Codex conversation rewind cannot restore files");
    this.requireHistoryIdle();
    await this.prepareSend();
    const fork = this.forkPoint(item);
    if (!fork.beforeTurnId) throw new Error("This message is not at the start of a Codex turn");
    this.rewinding = true;
    try {
      const copy = await this.forkThread(fork);
      this.flushNow();
      const thread = copy.thread as { id: string };
      if (this.currentThread() !== thread.id) throw new Error("Codex could not load the rewind");
      await this.loadHistory(thread.id);
      void this.request("thread/unsubscribe", { threadId: fork.threadId }).catch(() => {});
      this.readGoal(thread.id);
      this.showPicks();
      this.update((prev) => ({
        ...prev,
        card: undefined,
        goalClosed: undefined,
        ...(options.draft !== false
          ? { draft: { text: item.text, images: item.images, nonce: Date.now() } }
          : {}),
      }));
    } finally {
      this.rewinding = false;
    }
  }

  protected async stage(fork: NonNullable<CodexTabTarget["fork"]>): Promise<boolean> {
    if (!fork.profileId || sameProfile(fork.profileId, this.target.profileId)) return false;
    try {
      const result = unwrapIpcResult(
        await ipcCallResult("chat", "stageThread", {
          workspaceId: this.target.workspaceId,
          threadId: fork.threadId,
          fromProfileId: fork.profileId,
          ...(this.target.profileId ? { toProfileId: this.target.profileId } : {}),
        }),
      );
      return result.found;
    } catch (err) {
      log.warn(`thread ${fork.threadId} not staged: ${(err as Error).message}`);
      return false;
    }
  }

  protected readGoal(threadId: string | undefined): void {
    if (threadId) void this.request("thread/goal/get", { threadId }).catch(() => {});
  }

  async setGoalStatus(status: "active" | "paused"): Promise<void> {
    const threadId = this.currentThread();
    if (threadId) await this.ask("thread/goal/set", { threadId, status, origin: "user" });
  }

  async clearGoal(): Promise<void> {
    const threadId = this.currentThread();
    if (threadId) await this.ask("thread/goal/clear", { threadId });
  }

  async restart(): Promise<void> {
    if (this.rewinding || this.resumingSelection)
      throw new Error("Codex is changing the conversation");
    await (this.connectionRestart.whenIdle() ?? this.restartProgram());
  }

  profileConnectionChanged(profileId: string): void {
    if (this.profileId === profileId) this.connectionRestart.request(profileId);
  }

  protected async restartProgram(connectionChanged = false): Promise<boolean> {
    const { workspaceId, tabId } = this.target;
    if (this.model.process === "running") {
      await stopChatProgram(workspaceId, tabId);
    }
    this.flushNow();
    return this.start(connectionChanged ? { connectionChanged } : {});
  }

  protected readPlanUsage(): Promise<Record<string, unknown>> {
    return this.request("account/rateLimits/read", {});
  }

  async listThreads(): Promise<Omit<ListedSession, "profileId">[]> {
    await this.threadChange;
    if (!(await this.ensureRunning())) throw new Error("Codex is not running");
    return this.readThreadList(this.currentThread());
  }

  protected async readThreadList(own?: string): Promise<Omit<ListedSession, "profileId">[]> {
    const cwd = this.target.cwd;
    const canonical = this.canonicalCwd ?? this.model.canonicalCwd;
    const aliases = canonical && canonical !== cwd ? [cwd, canonical] : [cwd];
    const lists = await Promise.all(
      aliases.map(async (directory) => {
        const threads: Omit<ListedSession, "profileId">[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < THREAD_LIST_PAGES; page++) {
          const result = await this.request("thread/list", {
            cwd: directory,
            sortKey: "updated_at",
            limit: THREAD_LIST_LIMIT,
            modelProviders: [],
            ...(own ? { excludedThreadIds: [own] } : {}),
            ...(cursor ? { cursor } : {}),
          });
          threads.push(...threadsOf(result.data));
          const next = result.nextCursor;
          if (typeof next !== "string" || !next || next === cursor) break;
          if (threads.filter((t) => !t.openedByAgent).length >= THREAD_LIST_LIMIT) break;
          cursor = next;
        }
        return threads;
      }),
    );
    const seen = new Set<string>();
    let userThreads = 0;
    return lists
      .flat()
      .sort((a, b) => b.lastModified - a.lastModified)
      .filter((thread) => {
        if (seen.has(thread.sessionId) || userThreads >= THREAD_LIST_LIMIT) return false;
        seen.add(thread.sessionId);
        if (!thread.openedByAgent) userThreads++;
        return true;
      });
  }

  async deleteThread(threadId: string): Promise<void> {
    if (threadId === this.currentThread()) throw new Error("the tab's own thread");
    if (!(await this.ensureRunning())) throw new Error("Codex is not running");
    const read = await this.readThreadWhole(threadId).catch(() => null);
    const inherited = read ? await this.forkParentItems(threadId) : null;
    await readOpenHistories(this.target.workspaceId);
    await this.request("thread/delete", { threadId }).catch((error: unknown) => {
      if (error instanceof CodexReplyError && error.message.includes(FORKED_HISTORY_REFUSAL)) {
        throw new CodexForkedHistoryError(error.message);
      }
      throw error;
    });
    if (!read || !inherited) return;
    const { workspaceId, cwd, profileId } = this.target;
    void removeConversationAttachments(workspaceId, codexThreadItems(read), cwd, inherited, {
      threadId,
      ...(profileId ? { profileId } : {}),
    }).catch((error: Error) =>
      log.warn(`removing thread ${threadId}'s attachments: ${error.message}`),
    );
  }

  protected async forkParentItems(threadId: string): Promise<ChatItem[] | null> {
    const meta = await this.request("thread/read", { threadId, includeTurns: false }).catch(
      () => null,
    );
    const thread = meta?.thread as { forkedFromId?: unknown } | undefined;
    if (!thread) return null;
    const parent = thread.forkedFromId;
    if (parent === null || parent === undefined) return [];
    if (typeof parent !== "string") return null;
    const read = await this.readThreadWhole(parent).catch(() => null);
    return read ? codexThreadItems(read) : null;
  }
}
