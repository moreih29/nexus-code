import type { TranscriptPageResult } from "../../../../shared/ipc/contract";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import { type ChatModel, emptyModel, opensTurn } from "../model";
import { sameProfile } from "../profile-moves";
import type { ReplayResult } from "../tab-core";
import { ChatControllerBase } from "./controller-base";
import {
  forkCut,
  log,
  profileArg,
  type StartArgs,
  type TranscriptSource,
} from "./controller-support";
import {
  cutEntries,
  type HistoryCut,
  historyModel,
  joinHistory,
  modelUuids,
  sessionTitleOf,
  subagentIdOf,
  subagentLog,
  withSubagentLog,
} from "./history";
import { TranscriptPages } from "./transcript-pages";

export abstract class ChatControllerTranscript extends ChatControllerBase {
  open(): Promise<void> {
    if (this.opening) return this.opening;
    let show = () => {};
    this.shown = new Promise((resolve) => {
      show = resolve;
    });
    this.opening = this.doOpen(show).finally(() => {
      this.opening = null;
      this.shown = null;
      show();
    });
    return this.opening;
  }

  async openToRead(waitForProgram = false): Promise<void> {
    this.publicHistory = true;
    if (this.opening || this.state.phase === "idle") {
      const opening = this.open();
      await (!waitForProgram && this.shown ? Promise.race([opening, this.shown]) : opening);
    }
    await this.completeTranscript();
  }

  protected async doOpen(shown: () => void): Promise<void> {
    if (this.startup.failed) {
      shown();
      await this.start(this.startArgs());
      return;
    }
    this.flushNow();
    this.update((prev) => ({ ...prev, phase: "starting", error: undefined, model: emptyModel() }));
    let replay: ReplayResult;
    try {
      replay = await this.replay();
    } catch (err) {
      this.update((prev) => ({ ...prev, phase: "failed", error: (err as Error).message }));
      return;
    }
    if (replay.found) {
      const truncated = replay.truncated === true;
      this.earlierHistoryUnknown = truncated;
      this.titled = this.titled || this.state.model.items.some((item) => item.kind === "user");
      this.update((prev) => ({
        ...prev,
        phase: replay.running ? "ready" : "ended",
        truncated,
        model:
          replay.running && prev.model.process !== "running"
            ? { ...prev.model, process: "running" }
            : prev.model,
      }));
      if (truncated || this.state.model.resumed) await this.loadResumedHistory(truncated);
      if (!this.state.model.running) void this.syncGoal(!this.publicHistory);
      shown();
      return;
    }
    if (this.target.fork) {
      const fork = this.target.fork;
      await this.loadTranscript(fork.sessionId, forkCut(fork), this.forkProfile());
    } else if (this.sessionId) {
      await this.loadTranscript(this.sessionId);
    }
    shown();
    await this.start(this.startArgs());
  }

  protected startArgs(): StartArgs {
    const fork = this.target.fork;
    if (fork) return { resume: fork.sessionId, fork: true, resumeAt: fork.at };
    return this.sessionId ? { resume: this.sessionId } : {};
  }

  protected async loadResumedHistory(logTruncated: boolean): Promise<void> {
    const model = this.state.model;
    const fork = this.target.fork;
    const sessionId = model.sessionId ?? (fork ? undefined : this.sessionId);
    if (sessionId) {
      const uuids = modelUuids(model);
      const first = uuids.values().next().value;
      const before = logTruncated && first ? new Set([first]) : uuids;
      await this.loadTranscript(sessionId, { before }, undefined, logTruncated);
    } else if (fork) {
      await this.loadTranscript(fork.sessionId, forkCut(fork), this.forkProfile(), logTruncated);
    }
  }

  protected forkProfile(): string | undefined {
    const from = this.target.fork?.profileId;
    return from && !sameProfile(from, this.target.profileId) ? from : undefined;
  }

  protected transcriptArgs({ sessionId, profileId }: TranscriptSource) {
    return { workspaceId: this.target.workspaceId, sessionId, ...profileArg(profileId) };
  }

  protected async loadTranscript(
    sessionId: string,
    cut?: HistoryCut,
    profileId = this.target.profileId,
    logTruncated = false,
  ): Promise<void> {
    this.resetTranscript(logTruncated);
    const fork = this.target.fork;
    const source = {
      sessionId,
      profileId,
      cut,
      logTruncated,
      title: fork?.sessionId === sessionId ? fork.title : undefined,
    };
    this.transcriptSource = source;
    const args = this.transcriptArgs(source);
    try {
      if (this.publicHistory) {
        await this.readFullTranscript(source);
        return;
      }
      const page = unwrapIpcResult(
        await ipcCallResult("chat", "transcriptPage", {
          ...args,
          upTo: cut?.upTo,
          before: cut?.before ? [...cut.before] : undefined,
        }),
      );
      if (this.disposed || this.transcriptSource !== source || !page.found) return;
      if (logTruncated && cut?.before?.size && page.cutMatched === false) return;
      if (page.snapshot) {
        const pages = new TranscriptPages(page, page.snapshot);
        this.transcriptPages = pages;
        const current = () =>
          !this.disposed && this.transcriptSource === source && this.transcriptPages === pages;
        let history: ChatModel | undefined;
        try {
          history = await this.readTranscriptBatch(source, pages, current, "opening");
        } finally {
          if (current()) {
            this.publishTranscript(
              source,
              history ?? pages.project(this.liveCompacted()),
              pages.lines,
              pages.truncated,
              true,
            );
          }
        }
      } else await this.readFullTranscript(source, page);
    } catch (error) {
      log.warn(`transcript of ${sessionId} not read: ${(error as Error).message}`);
    }
  }

  protected liveCompacted(): boolean {
    const model = this.state.model;
    return [...model.items, ...(this.transcriptSource?.appended?.items ?? [])].some(
      (item) => item.kind === "notice" && item.code === "compacted",
    );
  }

  protected async readFullTranscript(
    source: TranscriptSource,
    legacy?: TranscriptPageResult,
  ): Promise<void> {
    const result =
      legacy ??
      unwrapIpcResult(await ipcCallResult("chat", "transcript", this.transcriptArgs(source)));
    if (this.disposed || this.transcriptSource !== source) return;
    if (!result.found && this.transcriptPages)
      throw new Error("The transcript is no longer available");
    if (!result.found) return;
    const live = source.appended ?? this.state.model;
    const before =
      this.transcriptPages &&
      !source.cut &&
      (source.appended || live.sessionId === source.sessionId)
        ? modelUuids(live)
        : undefined;
    const cut = source.cut ?? (before?.size ? { before } : undefined);
    const entries = cut ? cutEntries(result.lines, cut) : result.lines;
    const cutMatched = !!cut?.before?.size && entries.length < result.lines.length;
    if (source.logTruncated && cut?.before?.size && !cutMatched) {
      if (this.transcriptPages) throw new Error("The transcript no longer joins this conversation");
      return;
    }
    const history = historyModel(entries, undefined, undefined, this.liveCompacted());
    this.transcriptPages = undefined;
    this.publishTranscript(source, history, result.lines, result.truncated, true, cutMatched);
  }

  protected completeTranscript(): Promise<void> | undefined {
    if (this.fullTranscript) return this.fullTranscript;
    const source = this.transcriptSource;
    if (!source || !this.transcriptPages) return;
    const read = this.readFullTranscript(source).finally(() => {
      if (this.fullTranscript === read) this.fullTranscript = undefined;
    });
    this.fullTranscript = read;
    return read;
  }

  protected async readTranscriptBatch(
    source: TranscriptSource,
    pages: TranscriptPages,
    current: () => boolean,
    action: "opening" | "earlier",
    pageRead = action === "opening",
  ): Promise<ChatModel | undefined> {
    const args = this.transcriptArgs(source);
    const requested = new Set<string>();
    const shownFirst = this.state.history?.items[0]?.key;
    while (current()) {
      const cursor = pages.cursor;
      if (!pages.hasPartialRow && pageRead) {
        const read = pages.project(this.liveCompacted());
        const first = read.items[0];
        const enough =
          action === "opening"
            ? read.items.some(opensTurn)
            : first !== undefined && first.key !== shownFirst && opensTurn(first);
        if (enough || !cursor) return read;
      }
      if (!cursor || requested.has(cursor))
        throw new Error("The transcript cursor did not advance");
      requested.add(cursor);
      const result = await ipcCallResult("chat", "transcriptPage", { ...args, cursor });
      if (!current()) return;
      if (!result.ok && result.kind === "chat.transcript-cursor-stale") {
        pages.expireCursor();
        return;
      }
      pages.prepend(unwrapIpcResult(result));
      pageRead = true;
    }
  }

  async loadEarlier(): Promise<void> {
    const source = this.transcriptSource;
    const visible = this.transcriptPages;
    if (!source || !visible?.hasEarlier || this.state.historyPage?.loading) return;
    const current = () =>
      !this.disposed &&
      !this.changingSession &&
      this.transcriptSource === source &&
      this.transcriptPages === visible;
    this.update((prev) => ({ ...prev, historyPage: { hasEarlier: true, loading: true } }));
    try {
      let pages = visible.copy();
      let history = pages.cursor
        ? await this.readTranscriptBatch(source, pages, current, "earlier")
        : undefined;
      if (!current()) return;
      if (pages.cursorExpired) {
        visible.expireCursor();
        const page = visible.beforeAnchor
          ? unwrapIpcResult(
              await ipcCallResult("chat", "transcriptPage", {
                ...this.transcriptArgs(source),
                beforeAnchor: visible.beforeAnchor,
              }),
            )
          : undefined;
        if (!current()) return;
        if (!page?.anchored || !page.snapshot) {
          await this.readFullTranscript(source, page?.found && !page.snapshot ? page : undefined);
          return;
        }
        pages = new TranscriptPages(page, page.snapshot, visible);
        history = await this.readTranscriptBatch(source, pages, current, "earlier", true);
      }
      if (current() && history) {
        this.transcriptPages = pages;
        this.publishTranscript(source, history, pages.lines, pages.truncated, false);
      }
    } catch (error) {
      if (current()) throw error;
    } finally {
      if (this.transcriptPages === visible && this.transcriptSource === source) {
        this.update((prev) => ({
          ...prev,
          historyPage: { hasEarlier: visible.hasEarlier, loading: false },
        }));
      }
    }
  }

  async loadWholeHistory(): Promise<void> {
    while (this.transcriptPages?.hasEarlier) {
      const before = this.transcriptPages;
      await this.loadEarlier();
      if (this.transcriptPages === before) return;
    }
  }

  protected publishTranscript(
    source: TranscriptSource,
    projected: ChatModel,
    lines: readonly unknown[],
    truncated: boolean,
    initial: boolean,
    cutMatched = !!source.cut?.before?.size && this.transcriptPages?.cutMatched === true,
  ): void {
    const pages = this.transcriptPages;
    const historyTruncated = truncated || (source.logTruncated === true && !cutMatched);
    this.earlierHistoryUnknown = historyTruncated || pages?.hasEarlier === true;
    const read = source.appended
      ? { ...joinHistory(projected, source.appended), goal: projected.goal }
      : projected;
    const told = new Set(
      this.state.model.items.flatMap((item) => (item.kind === "task_end" ? [item.key] : [])),
    );
    const history =
      told.size > 0 ? { ...read, items: read.items.filter((item) => !told.has(item.key)) } : read;
    const title = source.title ?? (source.cut ? undefined : sessionTitleOf(lines));
    if (!this.titled && title) {
      this.titled = true;
      this.hooks.onTitle?.(title);
    } else if (!this.titled && (!pages || !this.earlierHistoryUnknown)) {
      const first = history.items.find((item) => item.kind === "user" && item.text.trim());
      if (first?.kind === "user") {
        this.titled = true;
        this.hooks.onFirstMessage?.(first.text.trim());
      }
    }
    this.update((prev) => {
      const agentItems = { ...history.agentItems, ...prev.history?.agentItems };
      return {
        ...prev,
        truncated: historyTruncated,
        history:
          history.items.length > 0 || Object.keys(agentItems).length > 0
            ? { ...history, agentItems }
            : null,
        historyPage: pages ? { hasEarlier: pages.hasEarlier, loading: false } : undefined,
        model:
          (initial || !prev.history?.goal) &&
          !this.liveGoalChanged &&
          prev.model.goal === undefined &&
          history.goal
            ? { ...prev.model, goal: history.goal }
            : prev.model,
      };
    });
  }

  protected resetTranscript(truncated = false): void {
    this.transcriptSource = undefined;
    this.transcriptPages = undefined;
    this.fullTranscript = undefined;
    this.earlierHistoryUnknown = truncated;
    this.liveGoalChanged = false;
    if (this.state.historyPage || this.state.truncated !== truncated) {
      this.update((prev) => ({ ...prev, truncated, historyPage: undefined }));
    }
  }

  async loadSubagent(toolUseId: string): Promise<void> {
    if (this.subagentsReading.has(toolUseId) || this.subagentsMissing.has(toolUseId)) return;
    const { history, model } = this.state;
    if (model.agentItems[toolUseId] || history?.agentItems[toolUseId]) return;
    const call = model.tools[toolUseId] ?? history?.tools[toolUseId];
    if (!call || call.status === "running" || call.status === "streaming") return;
    this.subagentsReading.add(toolUseId);
    try {
      if (!(await this.readSubagent(toolUseId, subagentIdOf(call)))) {
        this.subagentsMissing.add(toolUseId);
      }
    } finally {
      this.subagentsReading.delete(toolUseId);
    }
  }

  protected async readSubagent(toolUseId: string, agentId: string | undefined): Promise<boolean> {
    const { model } = this.state;
    const fork = this.target.fork;
    const places: { sessionId: string; profileId?: string }[] = [];
    for (const sessionId of [model.sessionId, this.sessionId]) {
      if (sessionId && !places.some((place) => place.sessionId === sessionId)) {
        places.push({ sessionId, profileId: this.target.profileId });
      }
    }
    if (fork && !places.some((place) => place.sessionId === fork.sessionId)) {
      places.push({
        sessionId: fork.sessionId,
        profileId: this.forkProfile() ?? this.target.profileId,
      });
    }
    for (const place of places) {
      try {
        const result = unwrapIpcResult(
          await ipcCallResult("chat", "subagentTranscript", {
            workspaceId: this.target.workspaceId,
            sessionId: place.sessionId,
            ...(agentId ? { agentId } : {}),
            toolUseId,
            ...profileArg(place.profileId),
          }),
        );
        if (!result.found) continue;
        const read = subagentLog(result.lines, toolUseId);
        this.update((prev) => ({
          ...prev,
          history: withSubagentLog(prev.history, toolUseId, read),
        }));
        return true;
      } catch (err) {
        log.warn(`subagent ${toolUseId} of ${place.sessionId} not read: ${(err as Error).message}`);
      }
    }
    return false;
  }
}
