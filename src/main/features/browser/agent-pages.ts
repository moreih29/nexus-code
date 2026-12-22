import { randomUUID } from "node:crypto";
import { BROWSER_PARTITION } from "../../../shared/browser/partition";
import type { TerminalOpener } from "../../../shared/chat/relay";
import { createLogger } from "../../../shared/log/main";
import type { BrowserHostWindow } from "./registry-support";

const logger = createLogger("agent-pages");

export const AGENT_PAGE_SIZE = { width: 1280, height: 800 };
export const AGENT_PAGES_PER_OPENER = 4;
export const AGENT_PAGES_IN_ALL = 12;
export const AGENT_PAGE_UNUSED_MS = 60 * 60 * 1000;

export interface AgentPageOwner {
  readonly workspaceId: string;
  readonly tabId: string;
}

export interface AgentPage {
  readonly id: string;
  readonly workspaceId: string;
  readonly owner: AgentPageOwner;
  readonly openedBy?: TerminalOpener;
  readonly openedFrom?: string;
  readonly openedAt: number;
  usedAt: number;
}

export interface AgentPageInfo {
  readonly id: string;
  readonly workspaceId: string;
  readonly owner: AgentPageOwner;
  readonly openedBy?: TerminalOpener;
  readonly openedFrom?: string;
  readonly url: string;
  readonly title: string;
}

export interface AgentPageRegistry {
  create(args: {
    tabId: string;
    workspaceId: string;
    url: string;
    partition: string;
    win: BrowserHostWindow;
    headless?: { width: number; height: number };
  }): void;
  destroy(args: { tabId: string }): void;
  get(tabId: string):
    | {
        readonly view: {
          readonly webContents: {
            getURL(): string;
            getTitle(): string;
            on(event: "did-navigate" | "page-title-updated", listener: () => void): unknown;
          };
        };
      }
    | undefined;
  navigate(args: { tabId: string; url: string }): void;
  goBack(args: { tabId: string }): void;
  goForward(args: { tabId: string }): void;
  reload(args: { tabId: string }): void;
}

export class AgentPagesFull extends Error {}

function sameOwner(a: AgentPageOwner, b: AgentPageOwner): boolean {
  return a.workspaceId === b.workspaceId && a.tabId === b.tabId;
}

export class AgentPages {
  private readonly pages = new Map<string, AgentPage>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly registry: () => AgentPageRegistry | null,
    private readonly window: () => BrowserHostWindow | null,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = randomUUID,
  ) {}

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private live(): AgentPage[] {
    const registry = this.registry();
    let dropped = false;
    for (const [id, page] of this.pages) {
      const unused = this.now() - page.usedAt >= AGENT_PAGE_UNUSED_MS;
      if (registry?.get(id) && !unused) continue;
      if (unused && registry?.get(id)) {
        registry.destroy({ tabId: id });
        logger.info(`closed a headless browser tab left unused (tab=${id})`);
      }
      this.pages.delete(id);
      dropped = true;
    }
    if (dropped) this.changed();
    return [...this.pages.values()];
  }

  open(
    workspaceId: string,
    owner: AgentPageOwner,
    url: string,
    openedBy?: TerminalOpener,
    signedIn = false,
  ): string {
    const registry = this.registry();
    const win = this.window();
    if (!registry || !win || win.isDestroyed()) {
      throw new Error("the app has no window to open a browser tab in");
    }
    const live = this.live();
    if (live.filter((page) => sameOwner(page.owner, owner)).length >= AGENT_PAGES_PER_OPENER) {
      throw new AgentPagesFull(
        `this session already has ${AGENT_PAGES_PER_OPENER} headless browser tabs; close one with nexus browser close`,
      );
    }
    if (live.length >= AGENT_PAGES_IN_ALL) {
      throw new AgentPagesFull(
        `${AGENT_PAGES_IN_ALL} headless browser tabs are open already; one has to be closed first`,
      );
    }
    const id = this.newId();
    registry.create({
      tabId: id,
      workspaceId,
      url,
      partition: signedIn ? BROWSER_PARTITION : `agent-browser-${id}`,
      win,
      headless: AGENT_PAGE_SIZE,
    });
    this.track({ id, workspaceId, owner, ...(openedBy ? { openedBy } : {}) });
    return id;
  }

  adopt(openerId: string, id: string): boolean | null {
    const opener = this.pages.get(openerId);
    if (!opener) return null;
    const live = this.live().filter((page) => page.id !== id);
    if (
      live.length >= AGENT_PAGES_IN_ALL ||
      live.filter((page) => sameOwner(page.owner, opener.owner)).length >= AGENT_PAGES_PER_OPENER
    ) {
      setImmediate(() => this.registry()?.destroy({ tabId: id }));
      return false;
    }
    const { workspaceId, owner, openedBy } = opener;
    this.track({
      id,
      workspaceId,
      owner,
      ...(openedBy ? { openedBy } : {}),
      openedFrom: openerId,
    });
    return true;
  }

  private track(page: Omit<AgentPage, "openedAt" | "usedAt">): void {
    const contents = this.registry()?.get(page.id)?.view.webContents;
    contents?.on("did-navigate", () => this.changed());
    contents?.on("page-title-updated", () => this.changed());
    const at = this.now();
    this.pages.set(page.id, { ...page, openedAt: at, usedAt: at });
    logger.info(
      `opened a headless browser tab (tab=${page.id}, workspace=${page.workspaceId}, by=${page.owner.workspaceId}:${page.owner.tabId})`,
    );
    this.changed();
  }

  list(workspaceId?: string): AgentPageInfo[] {
    const registry = this.registry();
    return this.live()
      .filter((page) => workspaceId === undefined || page.workspaceId === workspaceId)
      .map((page) => {
        const contents = registry?.get(page.id)?.view.webContents;
        return {
          id: page.id,
          workspaceId: page.workspaceId,
          owner: page.owner,
          ...(page.openedBy ? { openedBy: page.openedBy } : {}),
          ...(page.openedFrom && this.pages.has(page.openedFrom)
            ? { openedFrom: page.openedFrom }
            : {}),
          url: contents?.getURL() ?? "",
          title: contents?.getTitle() ?? "",
        };
      });
  }

  has(tabId: string): boolean {
    return this.live().some((page) => page.id === tabId);
  }

  used(tabId: string): void {
    const page = this.pages.get(tabId);
    if (page) page.usedAt = this.now();
  }

  navigate(tabId: string, action: "goto" | "back" | "forward" | "reload", url?: string): void {
    const registry = this.registry();
    if (!registry || !this.has(tabId)) return;
    this.used(tabId);
    if (action === "goto") registry.navigate({ tabId, url: url ?? "" });
    else if (action === "back") registry.goBack({ tabId });
    else if (action === "forward") registry.goForward({ tabId });
    else registry.reload({ tabId });
  }

  close(tabId: string): boolean {
    const page = this.pages.get(tabId);
    if (!page) return false;
    this.pages.delete(tabId);
    for (const child of [...this.pages.values()]) {
      if (child.openedFrom === tabId) this.close(child.id);
    }
    const registry = this.registry();
    if (registry?.get(tabId)) registry.destroy({ tabId });
    logger.info(`closed a headless browser tab (tab=${tabId})`);
    this.changed();
    return true;
  }

  release(tabId: string): boolean {
    if (!this.pages.delete(tabId)) return false;
    logger.info(`a headless browser tab became a tab in the app (tab=${tabId})`);
    this.changed();
    return true;
  }

  closeOwnedBy(owner: AgentPageOwner): number {
    const owned = [...this.pages.values()].filter((page) => sameOwner(page.owner, owner));
    for (const page of owned) this.close(page.id);
    return owned.length;
  }
}

let shared: AgentPages | null = null;

export function setAgentPages(pages: AgentPages | null): void {
  shared = pages;
}

export function agentPages(): AgentPages | null {
  return shared;
}

export function closeAgentPagesOf(workspaceId: string, tabId: string): void {
  shared?.closeOwnedBy({ workspaceId, tabId });
}
