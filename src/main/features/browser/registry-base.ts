import type { WebContents, WebContentsView } from "electron";
import { PopupTracker } from "./popup-tracker";
import {
  type BrowserAddressResolver,
  type BrowserLoadFailure,
  type CssBounds,
  logger,
  type TabEntry,
} from "./registry-support";
import type { PermissionHandlerDeps } from "./security";

export abstract class BrowserTabRegistryBase {
  protected readonly tabs = new Map<string, TabEntry>();

  protected readonly popups = new PopupTracker();

  protected readonly permissionDeps: PermissionHandlerDeps | undefined;

  protected readonly suspendedWindows = new Set<number>();

  protected readonly suspendGenerations = new Map<number, number>();

  protected readonly snapshotTabs = new Map<string, number>();

  protected readonly createListeners = new Set<(tabId: string, contents: WebContents) => void>();

  protected addressResolver: BrowserAddressResolver | null = null;

  protected readonly refusedListeners = new Set<
    (tabId: string, url: string, error: Error) => void
  >();

  protected readonly closedListeners = new Set<(tabId: string) => void>();

  protected readonly loadFailureListeners = new Set<
    (tabId: string, failure: BrowserLoadFailure | null) => void
  >();

  constructor(permissionDeps?: PermissionHandlerDeps) {
    this.permissionDeps = permissionDeps;
  }

  protected isSuspended(entry: TabEntry): boolean {
    return this.suspendedWindows.has(entry.windowId);
  }

  protected nextSuspendGeneration(windowId: number): number {
    const next = (this.suspendGenerations.get(windowId) ?? 0) + 1;
    this.suspendGenerations.set(windowId, next);
    return next;
  }

  get(tabId: string): Readonly<TabEntry> | undefined {
    return this.tabs.get(tabId);
  }

  setBounds(args: CssBounds & { tabId: string }): void {
    const { tabId, x, y, width, height } = args;
    const entry = this.tabs.get(tabId);
    if (!entry) {
      logger.warn(`[setBounds] unknown tabId: ${tabId}`);
      return;
    }

    if (width <= 0 || height <= 0) {
      return;
    }

    entry.lastBounds = { x, y, width, height };

    this.applyCssBounds(entry, entry.view, entry.lastBounds);
  }

  protected applyCssBounds(entry: TabEntry, view: WebContentsView, b: CssBounds): void {
    const zf = entry.win.webContents.getZoomFactor();
    view.setBounds({
      x: Math.round(b.x * zf),
      y: Math.round(b.y * zf),
      width: Math.round(b.width * zf),
      height: Math.round(b.height * zf),
    });
  }

  setActive(args: { tabId: string; active: boolean }): void {
    const { tabId, active } = args;
    const entry = this.tabs.get(tabId);
    if (!entry) {
      logger.warn(`[setActive] unknown tabId: ${tabId}`);
      return;
    }

    if (entry.active === active) return;

    if (active) {
      this.attachAndRestoreBounds(entry);
      if (entry.devtoolsOpen && entry.devtoolsView !== null) {
        this.attachAndRestoreDevtoolsBounds(entry);
      }
      entry.view.webContents.setBackgroundThrottling(false);
    } else {
      this.safeRemoveChildView(entry);
      if (entry.devtoolsOpen && entry.devtoolsView !== null) {
        this.safeRemoveDevtoolsChildView(entry);
      }
      entry.view.webContents.setBackgroundThrottling(true);
    }

    entry.active = active;
  }

  protected restorePageVisibility(entry: TabEntry): void {
    if (this.isSuspended(entry) || entry.loadFailure !== null) {
      entry.view.setVisible(false);
      return;
    }
    this.attachAndRestoreBounds(entry);
  }

  protected attachAndRestoreBounds(entry: TabEntry): void {
    entry.view.setVisible(!this.isSuspended(entry) && entry.loadFailure === null);
    const host = entry.win.contentView;
    const index = host.children.indexOf(entry.view);
    if (index === -1) {
      host.addChildView(entry.view);
    } else {
      host.removeChildView(entry.view);
      host.addChildView(entry.view, index);
    }
    const b = entry.lastBounds;
    if (b) {
      this.applyCssBounds(entry, entry.view, b);
    }
  }

  protected safeRemoveChildView(entry: TabEntry): void {
    try {
      entry.win.contentView.removeChildView(entry.view);
    } catch {}
  }

  protected attachAndRestoreDevtoolsBounds(entry: TabEntry): void {
    const dt = entry.devtoolsView;
    if (dt === null) return;
    dt.setVisible(!this.isSuspended(entry));
    entry.win.contentView.addChildView(dt);
    const b = entry.devtoolsBounds;
    if (b !== null) {
      this.applyCssBounds(entry, dt, b);
    }
  }

  protected safeRemoveDevtoolsChildView(entry: TabEntry): void {
    if (entry.devtoolsView === null) return;
    try {
      entry.win.contentView.removeChildView(entry.devtoolsView);
    } catch {}
  }

  listByWorkspace(workspaceId: string): string[] {
    const result: string[] = [];
    for (const [tabId, entry] of this.tabs) {
      if (entry.workspaceId === workspaceId) {
        result.push(tabId);
      }
    }
    return result;
  }

  closePopups(workspaceId: string): void {
    this.popups.closeWorkspace(workspaceId);
  }

  disposeWindow(windowId: number): void {
    for (const [tabId, entry] of [...this.tabs]) {
      if (entry.windowId === windowId) this.destroy({ tabId });
    }
    this.suspendedWindows.delete(windowId);
    this.suspendGenerations.delete(windowId);
  }

  disposeAll(): void {
    for (const tabId of [...this.tabs.keys()]) {
      this.destroy({ tabId });
    }
    this.popups.closeAll();
  }

  abstract destroy(args: { tabId: string }): void;
  protected abstract load(tabId: string, entry: TabEntry, url: string, label: string): void;
}
