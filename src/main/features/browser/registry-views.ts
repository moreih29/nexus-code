import { WebContentsView } from "electron";
import { excludeFromBroadcast } from "../../infra/ipc-router";
import { attemptLeave } from "./leave-guard";
import { BrowserTabRegistryBase } from "./registry-base";
import { type CssBounds, logger, type SuspendSnapshot, type TabEntry } from "./registry-support";

export abstract class BrowserTabViews extends BrowserTabRegistryBase {
  async suspendAll(opts: {
    captureSnapshot: boolean;
    windowId: number;
  }): Promise<SuspendSnapshot[]> {
    const { windowId } = opts;
    if (this.suspendedWindows.has(windowId)) return [];
    this.suspendedWindows.add(windowId);
    const gen = this.nextSuspendGeneration(windowId);

    const activeEntries = new Map<string, TabEntry>();
    for (const [tabId, entry] of this.tabs) {
      if (entry.windowId !== windowId) continue;
      if (entry.active && !entry.view.webContents.isDestroyed()) {
        activeEntries.set(tabId, entry);
      }
    }

    const snapshots = opts.captureSnapshot ? await this.captureActiveSnapshots(activeEntries) : [];

    if (gen !== this.suspendGenerations.get(windowId)) return [];

    for (const entry of activeEntries.values()) {
      if (!entry.active || entry.view.webContents.isDestroyed()) continue;
      entry.view.setVisible(false);
      if (
        entry.devtoolsOpen &&
        entry.devtoolsView !== null &&
        !entry.devtoolsView.webContents.isDestroyed()
      ) {
        entry.devtoolsView.setVisible(false);
      }
    }

    return snapshots.filter(({ tabId }) => {
      if (this.tabs.get(tabId) !== activeEntries.get(tabId)) return false;
      this.snapshotTabs.set(tabId, windowId);
      return true;
    });
  }

  resumeAll(windowId: number): string[] {
    if (!this.suspendedWindows.delete(windowId)) return [];
    this.nextSuspendGeneration(windowId);

    for (const entry of this.tabs.values()) {
      if (entry.windowId !== windowId) continue;
      if (entry.active && !entry.view.webContents.isDestroyed()) {
        this.restorePageVisibility(entry);
        if (
          entry.devtoolsOpen &&
          entry.devtoolsView !== null &&
          !entry.devtoolsView.webContents.isDestroyed()
        ) {
          entry.devtoolsView.setVisible(true);
        }
      }
    }
    const snapshotTabs: string[] = [];
    for (const [tabId, owner] of this.snapshotTabs) {
      if (owner !== windowId) continue;
      snapshotTabs.push(tabId);
      this.snapshotTabs.delete(tabId);
    }
    return snapshotTabs;
  }

  protected async captureActiveSnapshots(
    activeEntries: ReadonlyMap<string, TabEntry>,
  ): Promise<SuspendSnapshot[]> {
    const TINY_DATA_URL_THRESHOLD = 2_000;

    const captures = [...activeEntries].map(
      async ([tabId, entry]): Promise<SuspendSnapshot | null> => {
        try {
          if (entry.loadFailure) return null;
          const img = await entry.view.webContents.capturePage();
          if (img.isEmpty()) return null;
          const buf = img.toJPEG(75);
          const dataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
          if (dataUrl.length < TINY_DATA_URL_THRESHOLD) {
            return null;
          }
          return { tabId, dataUrl };
        } catch (err) {
          logger.warn(`[suspendAll] capturePage failed for ${tabId}: ${(err as Error).message}`);
          return null;
        }
      },
    );

    return (await Promise.all(captures)).filter((snapshot) => snapshot !== null);
  }

  navigate(args: { tabId: string; url: string }): void {
    const { tabId, url } = args;
    const entry = this.tabs.get(tabId);
    if (!entry) {
      logger.warn(`[navigate] unknown tabId: ${tabId}`);
      return;
    }
    this.load(tabId, entry, url, "navigate");
  }

  goBack(args: { tabId: string }): void {
    const entry = this.tabs.get(args.tabId);
    if (!entry) {
      logger.warn(`[goBack] unknown tabId: ${args.tabId}`);
      return;
    }
    if (entry.view.webContents.navigationHistory.canGoBack()) {
      entry.navigationRequest++;
      attemptLeave(entry.view.webContents, () => this.goBack(args));
      entry.view.webContents.navigationHistory.goBack();
    }
  }

  goForward(args: { tabId: string }): void {
    const entry = this.tabs.get(args.tabId);
    if (!entry) {
      logger.warn(`[goForward] unknown tabId: ${args.tabId}`);
      return;
    }
    if (entry.view.webContents.navigationHistory.canGoForward()) {
      entry.navigationRequest++;
      attemptLeave(entry.view.webContents, () => this.goForward(args));
      entry.view.webContents.navigationHistory.goForward();
    }
  }

  reload(args: { tabId: string; ignoreCache?: boolean }): void {
    const { tabId, ignoreCache } = args;
    const entry = this.tabs.get(tabId);
    if (!entry) {
      logger.warn(`[reload] unknown tabId: ${tabId}`);
      return;
    }
    if (entry.loadFailure) {
      this.load(tabId, entry, entry.loadFailure.url, "retry");
      return;
    }
    entry.navigationRequest++;
    attemptLeave(entry.view.webContents, () => this.reload(args));
    if (ignoreCache) {
      entry.view.webContents.reloadIgnoringCache();
    } else {
      entry.view.webContents.reload();
    }
  }

  openDevTools(args: { tabId: string }): { open: boolean } {
    const entry = this.tabs.get(args.tabId);
    if (!entry) {
      logger.warn(`[openDevTools] unknown tabId: ${args.tabId}`);
      return { open: false };
    }

    if (entry.devtoolsOpen) {
      if (!entry.view.webContents.isDestroyed()) {
        entry.view.webContents.closeDevTools();
      }
      this.safeRemoveDevtoolsChildView(entry);
      entry.devtoolsOpen = false;
      return { open: false };
    }

    if (entry.devtoolsView === null) {
      entry.devtoolsView = new WebContentsView({});
      excludeFromBroadcast(entry.devtoolsView.webContents);
    }

    if (entry.active) {
      this.attachAndRestoreDevtoolsBounds(entry);
    }

    entry.view.webContents.setDevToolsWebContents(entry.devtoolsView.webContents);
    entry.view.webContents.openDevTools({ mode: "detach" });
    entry.devtoolsOpen = true;
    return { open: true };
  }

  setDevToolsBounds(args: CssBounds & { tabId: string }): void {
    const { tabId, x, y, width, height } = args;
    const entry = this.tabs.get(tabId);
    if (!entry) {
      logger.warn(`[setDevToolsBounds] unknown tabId: ${tabId}`);
      return;
    }

    entry.devtoolsBounds = { x, y, width, height };

    if (entry.devtoolsView !== null && !entry.devtoolsView.webContents.isDestroyed()) {
      this.applyCssBounds(entry, entry.devtoolsView, entry.devtoolsBounds);
    }
  }
}
