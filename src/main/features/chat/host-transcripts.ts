import { randomUUID } from "node:crypto";
import { isPrintRunReader, PRINT_RUN_READER_PREFIX } from "../../../shared/chat/print-run-reader";
import type {
  ChatPeekTail,
  PrintRunReaderResult,
  PrintRunTranscriptResult,
  TranscriptPageResult,
} from "../../../shared/ipc/contract";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import type { AgentChannel } from "../../infra/agent/channel";
import { ChatHostAttachments } from "./host-attachments";
import {
  AgentProfileSelectionError,
  log,
  PRINT_RUN_READER_METHODS,
  PRINT_RUN_READER_THREAD_METHODS,
  PRINT_RUN_READERS,
  readerRefused,
} from "./host-support";

export abstract class ChatHostTranscripts extends ChatHostAttachments {
  async historySlots(
    workspaceId: string,
    agent: ChatAgent,
    conversation: string,
    profileId?: string,
  ): Promise<{ slots: string[]; found: boolean; truncated: boolean }> {
    let where: Record<string, string>;
    try {
      if (agent === "claude") {
        where = { sessionId: conversation, ...this.configDir(workspaceId, profileId) };
      } else {
        const codexHome = this.profileDir(workspaceId, "codex", profileId);
        where = { threadId: conversation, ...(codexHome ? { codexHome } : {}) };
      }
    } catch (error) {
      if (error instanceof AgentProfileSelectionError)
        return { slots: [], found: true, truncated: false };
      throw error;
    }
    const channel = await this.channelFor(workspaceId);
    const result = await channel
      .call<{ slots?: unknown; found?: unknown; truncated?: unknown }>("chat.historySlots", {
        workspaceId,
        ...where,
      })
      .catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code === "unsupported-method") return null;
        throw error;
      });
    const told = Array.isArray(result?.slots) ? result.slots : [];
    const slots = told.filter(
      (slot): slot is string => typeof slot === "string" && slot.length <= 300,
    );
    return {
      slots: slots.slice(-5_000),
      found: result?.found !== false,
      truncated: result?.truncated === true || slots.length > 5_000,
    };
  }

  async transcript(workspaceId: string, sessionId: string, profileId?: string): Promise<unknown> {
    const config = this.configDir(workspaceId, profileId);
    const channel = await this.channelFor(workspaceId);
    return channel.call("chat.transcript", {
      sessionId,
      ...config,
    });
  }

  async transcriptPage(
    workspaceId: string,
    sessionId: string,
    profileId: string | undefined,
    page: { cursor?: string; beforeAnchor?: string; upTo?: string; before?: string[] },
  ): Promise<TranscriptPageResult> {
    const args = { sessionId, ...this.configDir(workspaceId, profileId) };
    const channel = await this.channelFor(workspaceId);
    try {
      return await channel.call<TranscriptPageResult>("chat.transcriptPage", { ...args, ...page });
    } catch (error) {
      if (page.cursor || (error as { code?: unknown } | null)?.code !== "unsupported-method") {
        throw error;
      }
      const result = await channel.call<
        Pick<TranscriptPageResult, "found" | "lines" | "truncated">
      >("chat.transcript", args);
      return {
        found: result.found === true,
        lines: result.lines ?? [],
        truncated: result.truncated === true,
      };
    }
  }

  async peekTail(
    workspaceId: string,
    agent: ChatAgent,
    sessionId: string,
    profileId: string | undefined,
    page: { turns?: number; cursor?: string } = {},
  ): Promise<ChatPeekTail> {
    const channel = await this.options.workspaceManager.peekAgentChannel?.(workspaceId);
    if (!channel) return { offline: true };
    await channel.ready;
    try {
      if (agent === "claude") {
        const claude = await channel.call<TranscriptPageResult>("chat.transcriptPage", {
          sessionId,
          ...this.configDir(workspaceId, profileId),
          ...(page.cursor ? { cursor: page.cursor } : {}),
        });
        return { offline: false, claude };
      }
      const codexHome = this.profileDir(workspaceId, "codex", profileId);
      const codex = await channel.call<NonNullable<ChatPeekTail["codex"]>>("chat.rolloutTail", {
        threadId: sessionId,
        ...(codexHome ? { codexHome } : {}),
        ...(page.turns ? { turns: page.turns } : {}),
      });
      return { offline: false, codex };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "unsupported-method") {
        return { offline: false };
      }
      throw error;
    }
  }

  async printRunTranscript(
    workspaceId: string,
    tabId: string,
    runId: string,
    from: number | undefined,
  ): Promise<PrintRunTranscriptResult> {
    const none: PrintRunTranscriptResult = {
      found: false,
      lines: [],
      next: 0,
      reset: false,
      truncated: false,
    };
    const source = this.options.printRunSource?.(workspaceId, tabId, runId);
    if (source?.program !== "claude" || !source.sessionId || !source.home) return none;
    const channel = await this.upChannel(workspaceId);
    if (!channel) return none;
    try {
      const result = await channel.call<{
        found?: boolean;
        lines?: unknown[];
        next?: number;
        reset?: boolean;
        truncated?: boolean;
      }>("chat.runTranscript", {
        sessionId: source.sessionId,
        configDir: source.home,
        ...(from !== undefined ? { from } : {}),
      });
      return {
        found: result.found === true,
        lines: result.lines ?? [],
        next: typeof result.next === "number" ? result.next : 0,
        reset: result.reset === true,
        truncated: result.truncated === true,
      };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "unsupported-method") return none;
      throw error;
    }
  }

  protected async upChannel(workspaceId: string): Promise<AgentChannel | null> {
    const channel = await this.options.workspaceManager.peekAgentChannel?.(workspaceId);
    if (!channel) return null;
    await channel.ready;
    this.workspaces.add(workspaceId);
    this.subscribe(workspaceId, channel);
    return channel;
  }

  async startPrintRunReader(
    workspaceId: string,
    tabId: string,
    runId: string,
    opener?: number,
  ): Promise<PrintRunReaderResult> {
    const source = this.options.printRunSource?.(workspaceId, tabId, runId);
    if (source?.program !== "codex" || !source.sessionId || !source.home) {
      return { ok: false, reason: "none" };
    }
    if (this.disposed || !this.tabIntents.has(`${workspaceId}:${tabId}`)) {
      return { ok: false, reason: "none" };
    }
    if (!(await this.upChannel(workspaceId))) return { ok: false, reason: "none" };
    const readerTabId = `${PRINT_RUN_READER_PREFIX}${randomUUID()}`;
    const up = [...this.printRunReaders].filter(
      ([, reader]) => reader.workspaceId === workspaceId && reader.ownerTabId === tabId,
    );
    for (const [old] of up.slice(0, Math.max(0, up.length + 1 - PRINT_RUN_READERS))) {
      void this.closeTab(workspaceId, old).catch(() => {});
    }
    this.printRunReaders.set(readerTabId, {
      workspaceId,
      ownerTabId: tabId,
      threadId: source.sessionId,
      ...(opener !== undefined ? { opener } : {}),
    });
    const cwd = source.cwd ?? source.home;
    const remembered = this.codexProfiles.get(`${workspaceId}:${tabId}`);
    try {
      const launch = await this.prepareLaunch("codex", workspaceId, readerTabId, cwd, {
        profileId: remembered && this.options.profile?.(remembered) ? remembered : undefined,
        home: source.home,
        probeVersion: false,
        connection: false,
      });
      if (!launch.ok && launch.reason === "not-found") {
        this.tabIntents.delete(`${workspaceId}:${readerTabId}`);
        this.printRunReaders.delete(readerTabId);
        return { ok: false, reason: "not-found" };
      }
      if (!launch.ok) throw new Error(launch.message);
      await this.spawn(launch.key, launch.intent, launch.channel, {
        workspaceId,
        tabId: readerTabId,
        cwd,
        program: launch.program,
        args: ["app-server"],
        env: launch.env,
        resetLog: true,
      });
      return { ok: true, readerTabId };
    } catch (error) {
      void this.closeTab(workspaceId, readerTabId).catch(() => {});
      return { ok: false, reason: "failed", message: (error as Error).message };
    }
  }

  protected async sendToPrintRunReader(
    workspaceId: string,
    readerTabId: string,
    message: Record<string, unknown>,
  ): Promise<void> {
    const reader = this.printRunReaders.get(readerTabId);
    if (!reader || reader.workspaceId !== workspaceId) throw readerRefused("no such reader");
    const { method, id } = message;
    if (typeof method !== "string" || !PRINT_RUN_READER_METHODS.has(method)) {
      throw readerRefused("a run's reader only reads");
    }
    if (id !== undefined && typeof id !== "number" && typeof id !== "string") {
      throw readerRefused("a run's reader only reads");
    }
    const given = message.params;
    if (
      given !== undefined &&
      (typeof given !== "object" || given === null || Array.isArray(given))
    ) {
      throw readerRefused("a run's reader only reads");
    }
    let params = given as Record<string, unknown> | undefined;
    if (PRINT_RUN_READER_THREAD_METHODS.has(method)) {
      const named = params?.threadId;
      if (named !== undefined && named !== reader.threadId) {
        throw readerRefused("a run's reader reads its own run only");
      }
      params = { ...params, threadId: reader.threadId };
    }
    const channel = await this.upChannel(workspaceId);
    if (!channel) throw readerRefused("the reader's host is out of reach");
    await channel.call("chat.send", {
      workspaceId,
      tabId: readerTabId,
      message: {
        ...(id !== undefined ? { id } : {}),
        method,
        ...(params !== undefined ? { params } : {}),
      },
    });
  }

  closePrintRunReaders(workspaceId?: string, tabId?: string): void {
    for (const [readerTabId, reader] of [...this.printRunReaders]) {
      if (workspaceId !== undefined && reader.workspaceId !== workspaceId) continue;
      if (tabId !== undefined && reader.ownerTabId !== tabId) continue;
      void this.closeTab(reader.workspaceId, readerTabId).catch(() => {});
    }
  }

  closePrintRunReadersOf(opener: number): void {
    for (const [readerTabId, reader] of [...this.printRunReaders]) {
      if (reader.opener !== opener) continue;
      void this.closeTab(reader.workspaceId, readerTabId).catch(() => {});
    }
  }

  protected async prunePrintRunReaders(workspaceId: string, channel: AgentChannel): Promise<void> {
    try {
      const listed = await channel.call<{ sessions?: { tabId?: unknown }[] }>("chat.list", {
        workspaceId,
      });
      for (const session of listed.sessions ?? []) {
        const tabId = session.tabId;
        if (typeof tabId !== "string" || !isPrintRunReader(tabId)) continue;
        if (this.printRunReaders.has(tabId)) continue;
        await channel.call("chat.close", { workspaceId, tabId }).catch(() => {});
      }
    } catch (error) {
      log.warn(`could not list ${workspaceId}'s run readers: ${(error as Error).message}`);
    }
  }

  async subagentTranscript(
    workspaceId: string,
    sessionId: string,
    agent: { agentId?: string; toolUseId?: string },
    profileId?: string,
  ): Promise<unknown> {
    const config = this.configDir(workspaceId, profileId);
    const channel = await this.channelFor(workspaceId);
    return channel.call("chat.subagentTranscript", {
      sessionId,
      ...agent,
      ...config,
    });
  }

  async sessionFile(workspaceId: string, sessionId: string, profileId?: string): Promise<unknown> {
    const config = this.configDir(workspaceId, profileId);
    const channel = await this.channelFor(workspaceId);
    return channel.call("chat.sessionFile", {
      sessionId,
      ...config,
    });
  }

  async stageThread(
    workspaceId: string,
    threadId: string,
    options: { fromProfileId?: string; toProfileId?: string },
  ): Promise<unknown> {
    const from = this.profileDir(workspaceId, "codex", options.fromProfileId);
    const to = this.profileDir(workspaceId, "codex", options.toProfileId);
    const channel = await this.channelFor(workspaceId);
    return channel.call("chat.stageThread", {
      threadId,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    });
  }
}
