import { ipcCallResult } from "../../../ipc/client";
import { registerWorkspaceCleanup } from "../../../state/workspace-cleanup";
import type { ChatLine } from "../model";
import { ingestCodexPush } from "../plan-usage";
import type { ListedSession } from "../sessions";
import { chatKey, useChatStore } from "../store";
import { clearObservedQueued } from "../transport/queue";
import { CodexControllerSettings } from "./controller-settings";
import {
  CARD_REQUESTS,
  CodexReplyError,
  type CodexTabHooks,
  type CodexTabTarget,
  liveCodexResultThread,
  phaseAfter,
  UNSUPPORTED,
} from "./controller-support";
import { codexHistoryAvailable, codexServerVersion } from "./history";
import { invalidateCodexHistory } from "./history-catalog";
import { applyCodexLines, idKey, isThreadStatusChanged } from "./model";
import type { ContinuedCodexChoices } from "./profile-fork";
import { CodexReplyTooLongError } from "./turn-pages";

export {
  answerOf,
  CodexForkedHistoryError,
  type CodexPicks,
  CodexReplyError,
  type CodexTabHooks,
  type CodexTabTarget,
  isSupportedCodex,
  MIN_CODEX_VERSION,
  picksOf,
  suggestedPaths,
  threadStartParams,
  threadsOf,
} from "./controller-support";

export class CodexController extends CodexControllerSettings {
  static async destinationForkSettings(
    target: Pick<CodexTabTarget, "workspaceId" | "cwd" | "profileId">,
    choices: ContinuedCodexChoices,
  ) {
    const controller = new CodexController({ ...target, tabId: crypto.randomUUID() });
    try {
      if (!(await controller.start({}, true))) {
        throw new Error(
          controller.state.error ?? "Codex could not resolve the destination profile",
        );
      }
      return await controller.resolveForkSettings(choices);
    } finally {
      await controller.close();
    }
  }

  static async catalog(
    target: Omit<CodexTabTarget, "tabId">,
  ): Promise<Omit<ListedSession, "profileId">[]> {
    const controller = new CodexController({
      ...target,
      tabId: crypto.randomUUID(),
    });
    try {
      if (!(await controller.start({}, true))) {
        throw new Error(controller.state.error ?? "Codex could not list threads");
      }
      return await controller.readThreadList();
    } finally {
      await controller.close();
    }
  }

  static async savedThreadTurns(
    target: Pick<CodexTabTarget, "workspaceId" | "cwd" | "profileId">,
    threadIds: readonly string[],
    itemsView: "summary" | "full" = "summary",
  ): Promise<Map<string, unknown[]>> {
    const controller = new CodexController({ ...target, tabId: crypto.randomUUID() });
    const found = new Map<string, unknown[]>();
    try {
      if (!(await controller.start({}, true))) return found;
      if (!codexHistoryAvailable(codexServerVersion(controller.model, controller.state.version)))
        return found;
      for (const threadId of threadIds) {
        try {
          const read = (view: typeof itemsView) =>
            controller
              .request("thread/turns/list", { threadId, itemsView: view, limit: 1 })
              .catch(() => undefined);
          const page = (await read(itemsView)) ?? (itemsView === "full" && (await read("summary")));
          if (page) {
            if (Array.isArray(page.data) && page.data.length > 0) found.set(threadId, page.data);
            continue;
          }
          const turns = await controller.request("thread/turns/list", {
            threadId,
            itemsView: "notLoaded",
            limit: 1,
          });
          if (Array.isArray(turns.data) && turns.data.length > 0) found.set(threadId, []);
        } catch {}
      }
      return found;
    } finally {
      await controller.close();
    }
  }

  static async probePlanUsage(target: Pick<CodexTabTarget, "workspaceId" | "cwd" | "profileId">) {
    const controller = new CodexController({ ...target, tabId: crypto.randomUUID() });
    try {
      if (!(await controller.start({}, true))) {
        throw new Error(controller.state.error ?? "Codex could not read plan usage");
      }
      return await controller.readPlanUsage();
    } finally {
      await controller.close();
    }
  }

  loadSubagent(id: string): Promise<void> {
    const known = this.readingAgents.get(id);
    if (known) return known;
    if (this.state.phase !== "ready" || this.model.tasks[id]?.type !== "codex_subagent")
      return Promise.resolve();
    if (this.subagentReadDelay(id) > 0) return Promise.resolve();
    const parent = this.model.threadId;
    this.readAgentAt.set(id, Date.now());
    const paged = this.historyPaged();
    const read = this.request("thread/read", { threadId: id, includeTurns: !paged })
      .then(async (result) => {
        if (paged) await this.readSubagentTurns(id);
        return result;
      })
      .then((result) => {
        this.flushNow();
        const child = result.thread as { id?: unknown; updatedAt?: unknown } | undefined;
        if (
          this.model.threadId === parent &&
          child?.id === id &&
          typeof child.updatedAt === "number"
        ) {
          this.readAgentVersion.set(id, child.updatedAt);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (this.readingAgents.get(id) !== read) return;
        this.readingAgents.delete(id);
        if (this.dirtyAgents.has(id)) this.armSubagentRefresh();
      });
    this.readingAgents.set(id, read);
    return read;
  }

  protected subagentReadDelay(id: string): number {
    return (this.readAgentAt.get(id) ?? -Infinity) + 2_000 - Date.now();
  }

  protected scheduleSubagents(childId?: string): void {
    if (childId) this.dirtyAgents.add(childId);
    else this.discoverAgents = true;
    this.armSubagentRefresh();
  }

  protected armSubagentRefresh(delay = 400): void {
    if (this.disposed || this.refreshingAgents || this.agentRefresh !== undefined) return;
    this.agentRefresh = setTimeout(() => {
      this.agentRefresh = undefined;
      void this.refreshSubagents();
    }, delay);
  }

  protected async refreshSubagents(): Promise<void> {
    if (this.refreshingAgents || this.disposed) return;
    this.refreshingAgents = true;
    try {
      this.flushNow();
      const threadId = this.model.threadId;
      if (!threadId || this.state.phase !== "ready") return;
      if (this.discoverAgents) {
        this.discoverAgents = false;
        await this.discoverSubagents(threadId);
      }
      if (this.model.threadId !== threadId || this.disposed) return;

      for (const id of this.dirtyAgents) {
        if (this.model.tasks[id]?.type !== "codex_subagent") {
          this.dirtyAgents.delete(id);
          continue;
        }
        if (this.readingAgents.has(id) || this.subagentReadDelay(id) > 0) continue;
        this.dirtyAgents.delete(id);
        void this.loadSubagent(id);
      }
    } finally {
      this.refreshingAgents = false;
      if (this.state.phase === "ready" && this.model.threadId) {
        let next = this.discoverAgents ? 400 : Infinity;
        for (const id of this.dirtyAgents) {
          if (!this.readingAgents.has(id)) next = Math.min(next, this.subagentReadDelay(id));
        }
        if (Number.isFinite(next)) this.armSubagentRefresh(Math.max(400, next));
      }
    }
  }

  protected async discoverSubagents(threadId: string): Promise<void> {
    const changed = new Set<string>();
    if (codexHistoryAvailable(codexServerVersion(this.model, this.state.version))) {
      const before = this.model.tasks;
      const result = await this.request("thread/list", {
        parentThreadId: threadId,
        sourceKinds: ["subAgentThreadSpawn"],
        sortKey: "updated_at",
        limit: 20,
      }).catch(() => undefined);
      this.flushNow();
      if (this.model.threadId !== threadId || this.disposed) return;
      for (const raw of Array.isArray(result?.data) ? result.data : []) {
        const child = raw as { id?: unknown; updatedAt?: unknown } | null;
        if (
          typeof child?.id === "string" &&
          ((typeof child.updatedAt === "number" &&
            child.updatedAt !== this.readAgentVersion.get(child.id)) ||
            (before[child.id]?.status === "running" &&
              this.model.tasks[child.id]?.status !== "running"))
        ) {
          changed.add(child.id);
        }
      }
    }
    const children = Object.values(this.model.tasks)
      .filter((task) => task.type === "codex_subagent")
      .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
      .slice(0, 20);
    for (const { taskId } of children) {
      if (!this.model.nativeTranscripts?.[taskId] || changed.has(taskId))
        this.dirtyAgents.add(taskId);
    }
  }

  receive(line: ChatLine): void {
    if (this.disposed) return;
    this.inspectLine(line);
    if (this.live.holds(line)) return;
    this.buffered.push(line);
    if (this.hooks.onTurnEnd && liveCodexResultThread(line)) this.flushNow();
    else if (this.flushTimer === null) this.flushTimer = setTimeout(() => this.flushNow(), 16);
  }

  private failDropped(id: unknown): void {
    const key = idKey(id);
    const dropped = key ? [key] : [...this.pending.keys()];
    for (const each of dropped) {
      const entry = this.pending.get(each);
      if (!entry) continue;
      clearTimeout(entry.timer);
      this.pending.delete(each);
      entry.reject(new CodexReplyTooLongError());
    }
  }

  protected inspectLine(line: ChatLine): void {
    const message = line.message as Record<string, unknown> | undefined;
    if (line.dir === "sys" && message?.event === "dropped" && !line.replay)
      this.failDropped(message.id);
    if (line.dir !== "out" || !message) return;
    const key = idKey(message.id);
    const method = typeof message.method === "string" ? message.method : undefined;
    if (key && !method) {
      const entry = this.pending.get(key);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(key);
      const error = message.error as { message?: unknown; code?: unknown } | undefined;
      if (error) {
        entry.reject(
          Object.assign(new CodexReplyError(String(error.message ?? "error")), {
            code: error.code,
          }),
        );
      } else entry.resolve((message.result as Record<string, unknown>) ?? {});
      return;
    }
    if (line.replay) return;
    if (key && method && !CARD_REQUESTS.has(method)) {
      const reply =
        method === "mcpServer/elicitation/request"
          ? { id: message.id, result: { action: "decline", content: null, _meta: null } }
          : { id: message.id, error: UNSUPPORTED };
      void this.write(reply).catch(() => {});
      return;
    }
    const params = message.params as
      | {
          threadId?: string;
          item?: { type?: string; agentThreadId?: unknown; receiverThreadIds?: unknown };
          status?: { type?: unknown };
        }
      | undefined;
    const from = params?.threadId;
    if (from && from === this.model.threadId && method === "turn/completed") {
      invalidateCodexHistory(this.target.workspaceId);
    }
    const childBecameIdle =
      isThreadStatusChanged(method) &&
      (params?.status?.type === "idle" || params?.status?.type === "systemError");
    if (
      (method === "item/completed" || method === "turn/completed" || childBecameIdle) &&
      from &&
      this.model.tasks[from]?.type === "codex_subagent"
    ) {
      this.scheduleSubagents(from);
    }
    if (method === "item/completed" && from === this.model.threadId) {
      const item = params?.item;
      const children =
        item?.type === "collabAgentToolCall" && Array.isArray(item.receiverThreadIds)
          ? item.receiverThreadIds
          : item?.type === "subAgentActivity"
            ? [item.agentThreadId]
            : [];
      for (const id of children) {
        if (typeof id !== "string" || id === from) continue;
        if (this.model.tasks[id]?.type !== "codex_subagent") this.scheduleSubagents();
        this.scheduleSubagents(id);
      }
    }
    if (method === "account/login/completed") void this.refreshAccount();
    if (method === "account/rateLimits/updated") {
      const params = message.params as Record<string, unknown> | undefined;
      ingestCodexPush(this.usageKey(), params?.rateLimits, Date.now());
    }
  }

  flushNow(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.buffered.length === 0) return;
    const lines = this.buffered;
    this.buffered = [];
    const before = this.model;
    const model = applyCodexLines(before, lines, undefined, this.state.version);
    if (model === before) return;
    if (model.running || model.lastResult) this.markThreadUsed();
    this.update((prev) => ({ ...prev, model, phase: phaseAfter(prev.phase, model) }));
    const pendingPick = this.turnPicks;
    if (
      pendingPick &&
      model.items !== before.items &&
      model.items.some(
        (item) =>
          item.kind === "user" &&
          item.key === `u-${pendingPick.clientId}` &&
          item.state === "taken",
      )
    ) {
      this.confirmTurnPicks(pendingPick.clientId);
    }
    if (model.threadId) this.rememberThread(model.threadId);
    if (
      model.lastResult !== before.lastResult &&
      model.threadId &&
      lines.some((line) => liveCodexResultThread(line) === model.threadId)
    )
      this.hooks.onTurnEnd?.(model);
    if (model.threadId && model.threadId !== before.threadId) {
      this.dirtyAgents.clear();
      this.readAgentAt.clear();
      this.readAgentVersion.clear();
      this.readingAgents.clear();
      this.scheduleSubagents();
    }
    if (model.threadName && model.threadName !== before.threadName) {
      this.titled = true;
      if (!this.resumingSelection) this.hooks.onTitle?.(model.threadName);
    }
    if (
      model.items !== before.items &&
      this.state.queue.some((item) => item.status === "unconfirmed")
    )
      this.update((prev) => clearObservedQueued(prev, (id) => this.sawQueuedMessage(id)));
    if ((before.running && !model.running) || before.toolCompletedSeq !== model.toolCompletedSeq) {
      this.sendNextQueued();
    }
    if (before.running && !model.running) {
      if (
        Object.values(model.tasks).some(
          (task) => task.type === "codex_subagent" && task.status === "running",
        )
      ) {
        this.scheduleSubagents();
      }
    }
    if (model.process === "exited" && before.process !== "exited") {
      this.limitsReadable = false;
      this.ready = Promise.resolve(false);
      this.rejectPending("the program exited");
    }
  }

  protected rejectPending(reason: string): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  async close(): Promise<void> {
    const { workspaceId, tabId } = this.target;
    this.dispose();
    await ipcCallResult("chat", "close", { workspaceId, tabId }).catch(() => {});
  }

  dispose(): void {
    if (this.disposed) return;
    this.rejectPending("the tab closed");
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.disposed = true;
    this.connectionRestart.dispose();
    this.resyncRetry.stop();
    clearTimeout(this.agentRefresh);
    this.removeReceiver();
    this.leavePlanUsage();
    useChatStore.getState().remove(this.key);
    controllers.delete(this.key);
  }
}

const controllers = new Map<string, CodexController>();

registerWorkspaceCleanup((workspaceId) => {
  const prefix = `${workspaceId}:`;
  for (const [key, controller] of controllers) {
    if (key.startsWith(prefix)) controller.dispose();
  }
});

export function codexController(target: CodexTabTarget, hooks?: CodexTabHooks): CodexController {
  const key = chatKey(target.workspaceId, target.tabId);
  let controller = controllers.get(key);
  if (!controller) {
    controller = new CodexController(target, hooks);
    controllers.set(key, controller);
  } else if (hooks) {
    controller.setHooks(hooks);
  }
  return controller;
}

export function existingCodexController(
  workspaceId: string,
  tabId: string,
): CodexController | undefined {
  return controllers.get(chatKey(workspaceId, tabId));
}

export function refreshCodexProfileConnection(profileId: string): void {
  for (const controller of controllers.values()) controller.profileConnectionChanged(profileId);
}

export function closeCodexTab(workspaceId: string, tabId: string): void {
  const controller = controllers.get(chatKey(workspaceId, tabId));
  if (controller) {
    void controller.close();
    return;
  }
  void ipcCallResult("chat", "close", { workspaceId, tabId }).catch(() => {});
}
