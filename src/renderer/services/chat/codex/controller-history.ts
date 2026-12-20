import { CodexControllerBase } from "./controller-base";
import { log, RESUME_TIMEOUT_MS } from "./controller-support";
import {
  appendCodexForkPage,
  codexHistoryAvailable,
  codexServerVersion,
  emptyCodexForkPages,
} from "./history";
import {
  HISTORY_PAGE_TURNS,
  requestTurnsPage,
  type TurnPageSize,
  widerTurnPage,
} from "./turn-pages";

export abstract class CodexControllerHistory extends CodexControllerBase {
  private historyPageSize: TurnPageSize = { limit: HISTORY_PAGE_TURNS, itemsView: "full" };

  protected historyPaged(): boolean {
    this.flushNow();
    return codexHistoryAvailable(codexServerVersion(this.model, this.state.version));
  }

  private async readHistoryPage(threadId: string, cursor?: string): Promise<void> {
    const { size } = await requestTurnsPage(
      (method, params) => this.request(method, params, RESUME_TIMEOUT_MS),
      { threadId, sortDirection: "desc", ...(cursor ? { cursor } : {}) },
      this.historyPageSize,
    );
    this.historyPageSize = widerTurnPage(size, HISTORY_PAGE_TURNS);
    this.flushNow();
  }

  protected async loadHistory(threadId: string): Promise<void> {
    try {
      await this.readHistoryPage(threadId);
      if (this.model.history?.threadId === threadId) {
        this.update((prev) => (prev.truncated ? { ...prev, truncated: false } : prev));
      }
    } catch (error) {
      log.warn(`thread ${threadId} history not read: ${(error as Error).message}`);
      if (!this.disposed) this.update((prev) => ({ ...prev, truncated: true }));
    }
  }

  async loadEarlier(): Promise<void> {
    this.flushNow();
    const history = this.model.history;
    if (!history || typeof history.nextCursor !== "string" || this.state.historyPage?.loading)
      return;
    this.update((prev) => ({ ...prev, historyPage: { hasEarlier: true, loading: true } }));
    try {
      await this.readHistoryPage(history.threadId, history.nextCursor);
    } finally {
      if (!this.disposed) this.update((prev) => ({ ...prev, historyPage: undefined }));
    }
  }

  async loadWholeHistory(): Promise<void> {
    for (;;) {
      this.flushNow();
      const cursor = this.model.history?.nextCursor;
      if (typeof cursor !== "string") return;
      await this.loadEarlier();
      this.flushNow();
      if (this.model.history?.nextCursor === cursor) return;
    }
  }

  protected async readTurnIds(threadId: string): Promise<string[]> {
    let pages = emptyCodexForkPages();
    while (pages.nextCursor !== null) {
      const cursor = pages.nextCursor;
      const result = await this.request(
        "thread/turns/list",
        {
          threadId,
          sortDirection: "asc",
          itemsView: "notLoaded",
          limit: 100,
          ...(cursor ? { cursor } : {}),
        },
        RESUME_TIMEOUT_MS,
      );
      const page = appendCodexForkPage(pages, cursor, result);
      if (!page) throw new Error("Codex could not list the thread's turns");
      pages = page;
    }
    return pages.turns;
  }

  protected async readSubagentTurns(threadId: string): Promise<void> {
    await requestTurnsPage(
      (method, params) => this.request(method, params, RESUME_TIMEOUT_MS),
      { threadId, sortDirection: "desc" },
      { limit: HISTORY_PAGE_TURNS, itemsView: "full" },
    );
  }
}
