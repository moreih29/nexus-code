import { randomUUID } from "node:crypto";
import type { BrowserWindow, Session, WebContents } from "electron";
import { BaseWindow, WebContentsView } from "electron";
import { sharedBrowserPartition } from "../../../shared/browser/partition";
import { profileIdOf } from "../../../shared/browser/profiles";
import { isTabLoadAllowed } from "../../../shared/security/navigation-allowlist";
import { namePage } from "../window/page-health";
import { AGENT_PAGE_SIZE } from "./agent-pages";
import { allowClipboard, keepFromClipboard } from "./clipboard-guard";
import { leaveDialogsToTheDriver, showDialogsOverWindow } from "./dialogs";
import { drawEachPageUnseen } from "./first-frame";
import { attemptLeave, guardLeaving } from "./leave-guard";
import { installLocalFileReadGuard } from "./local-files";
import { installAppScrollbarStyle } from "./page-style";
import {
  type BrowserAddressResolver,
  type BrowserHostWindow,
  type BrowserLoadFailure,
  logger,
  type TabEntry,
} from "./registry-support";
import { BrowserTabViews } from "./registry-views";
import {
  buildBrowserTabWebPreferences,
  installNavigationGuards,
  installPermissionHandler,
} from "./security";

const UNCLAIMED_TAB_MS = 15_000;

export class BrowserTabRegistry extends BrowserTabViews {
  private readonly headlessPages = new WeakSet<WebContents>();
  private readonly headlessSessions = new WeakSet<Session>();
  private readonly pageWorkspaces = new WeakMap<WebContents, string>();
  private readonly unseenHosts = new Map<string, BaseWindow>();

  private readonly unseenPopups = new Map<string, Set<BrowserWindow>>();
  private readonly unclaimed = new Set<string>();
  private readonly openedListeners = new Set<
    (openerTabId: string, tabId: string, url: string) => void
  >();

  private keepPopupUnseen(tabId: string, popup: BrowserWindow): void {
    const popups = this.unseenPopups.get(tabId) ?? new Set<BrowserWindow>();
    this.unseenPopups.set(tabId, popups);
    popups.add(popup);
    popup.webContents.setAudioMuted(true);
    popup.once("closed", () => popups.delete(popup));
  }

  private takeUnseenPopups(tabId: string): BrowserWindow[] {
    const popups = [...(this.unseenPopups.get(tabId) ?? [])];
    this.unseenPopups.delete(tabId);
    return popups.filter((popup) => !popup.isDestroyed());
  }

  private leaveUnseenHost(tabId: string, entry: TabEntry): void {
    const host = this.unseenHosts.get(tabId);
    if (!host) return;
    this.unseenHosts.delete(tabId);
    if (host.isDestroyed()) return;
    try {
      host.contentView.removeChildView(entry.view);
    } catch {}
    host.destroy();
  }

  certificateAsk(contents: WebContents): "ask" | "none" | "default" {
    if (this.headlessPages.has(contents)) return "none";
    return this.pageWorkspaces.has(contents) ? "ask" : "default";
  }

  isHeadless(tabId: string): boolean {
    const entry = this.tabs.get(tabId);
    return entry !== undefined && this.headlessPages.has(entry.view.webContents);
  }

  showInWindow(tabId: string, win: BrowserHostWindow): boolean {
    const entry = this.tabs.get(tabId);
    if (entry && this.unclaimed.delete(tabId)) {
      entry.win = win;
      entry.windowId = win.webContents.id;
      return true;
    }
    if (!entry || !this.headlessPages.has(entry.view.webContents)) return false;
    this.headlessPages.delete(entry.view.webContents);
    this.headlessSessions.delete(entry.view.webContents.session);
    this.leaveUnseenHost(tabId, entry);
    allowClipboard(entry.view.webContents);
    for (const popup of this.takeUnseenPopups(tabId)) {
      popup.webContents.setAudioMuted(false);
      popup.show();
    }
    entry.win = win;
    entry.windowId = win.webContents.id;
    entry.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    entry.view.webContents.setBackgroundThrottling(true);
    entry.view.webContents.setAudioMuted(false);
    return true;
  }

  holdForCapture(tabId: string): boolean {
    const entry = this.tabs.get(tabId);
    if (!entry || entry.view.webContents.isDestroyed()) return false;
    if (this.headlessPages.has(entry.view.webContents)) {
      entry.view.webContents.invalidate();
      return true;
    }
    return (
      entry.active &&
      !this.suspendedWindows.has(entry.windowId) &&
      (entry.lastBounds?.width ?? 0) > 0 &&
      (entry.lastBounds?.height ?? 0) > 0
    );
  }

  create(args: {
    tabId: string;
    workspaceId: string;
    url: string;
    partition: string;
    win: BrowserHostWindow;
    headless?: { width: number; height: number };
    adopt?: WebContents;
  }): void {
    const { tabId, workspaceId, url, win, headless, adopt } = args;
    const partition = sharedBrowserPartition(args.partition);

    if (this.tabs.has(tabId)) {
      logger.warn(`[create] tabId ${tabId} already exists — destroying and recreating`);
      this.destroy({ tabId });
    }

    const webPreferences = {
      ...buildBrowserTabWebPreferences(partition),
      ...(headless ? { disableHtmlFullscreenWindowResize: true } : {}),
    };
    const view = new WebContentsView(adopt ? { webContents: adopt } : { webPreferences });

    const entry: TabEntry = {
      view,
      win,
      windowId: win.webContents.id,
      workspaceId,
      partition,
      loadFailure: null,
      requestedUrl: url,
      navigationRequest: 0,
      recoveryNavigationRequest: null,
      forwardedAddress: null,
      active: false,
      lastBounds: null,
      devtoolsView: null,
      devtoolsBounds: null,
      devtoolsOpen: false,
    };
    this.tabs.set(tabId, entry);
    namePage(view.webContents, `browser tab ${workspaceId}:${tabId}`);
    const { session } = view.webContents;
    if (headless) {
      this.headlessPages.add(view.webContents);
      if (!partition.startsWith("persist:")) this.headlessSessions.add(session);
    }
    this.pageWorkspaces.set(view.webContents, workspaceId);
    installPermissionHandler(
      session,
      this.permissionDeps,
      (contents) => this.pageWorkspaces.get(contents) ?? workspaceId,
      (contents) =>
        contents ? this.headlessPages.has(contents) : this.headlessSessions.has(session),
      profileIdOf(partition) ?? "",
    );
    installLocalFileReadGuard(view.webContents);
    installNavigationGuards(
      view.webContents,
      undefined,
      (popup) => {
        this.pageWorkspaces.set(popup.webContents, workspaceId);
        this.popups.track(workspaceId, popup);
        if (this.headlessPages.has(view.webContents)) this.keepPopupUnseen(tabId, popup);
      },
      false,
      () => this.headlessPages.has(view.webContents),
      (target) => {
        if (this.openedListeners.size === 0) return null;
        return (page) => this.adopt(tabId, entry, page, target);
      },
    );
    guardLeaving(view.webContents);
    installAppScrollbarStyle(view.webContents);
    showDialogsOverWindow(view.webContents, () => entry.win as BrowserWindow);
    view.webContents.setBackgroundThrottling(!headless);
    if (headless) {
      const host = new BaseWindow({
        show: false,
        frame: false,
        skipTaskbar: true,
        focusable: false,
        ...headless,
      });
      this.unseenHosts.set(tabId, host);
      host.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, ...headless });
      view.webContents.setAudioMuted(true);
      leaveDialogsToTheDriver(view.webContents, () => this.headlessPages.has(view.webContents));
      keepFromClipboard(view.webContents, () => this.headlessPages.has(view.webContents));
      drawEachPageUnseen(
        view.webContents,
        () => this.headlessPages.has(view.webContents),
        () => {
          if (host.isDestroyed()) return;
          if (process.platform === "darwin") {
            host.contentView.removeChildView(view);
            host.contentView.addChildView(view);
            return;
          }
          const bounds = view.getBounds();
          view.setBounds({ ...bounds, width: bounds.width - 1 });
          view.setBounds(bounds);
        },
        process.platform === "darwin" ? "dom-ready" : "did-navigate",
      );
    }

    view.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument, url }) => {
      if (!isMainFrame || isSameDocument) return;
      entry.requestedUrl = url;
      entry.recoveryNavigationRequest = null;
    });
    view.webContents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      const forward = entry.forwardedAddress;
      this.setLoadFailure(tabId, entry, {
        url: forward?.target === url ? forward.requested : url || entry.requestedUrl,
        description: description || `NET_ERROR_${code}`,
        code,
      });
    });
    view.webContents.on("did-navigate", () => this.setLoadFailure(tabId, entry, null));
    view.webContents.on("did-finish-load", () => {
      const recoveryRequest = entry.recoveryNavigationRequest;
      entry.recoveryNavigationRequest = null;
      if (
        recoveryRequest === entry.navigationRequest &&
        this.tabs.get(tabId) === entry &&
        entry.active &&
        !this.isSuspended(entry)
      ) {
        this.attachAndRestoreBounds(entry);
      }
    });
    view.webContents.on("render-process-gone", () => {
      entry.navigationRequest++;
      const url = view.webContents.isLoadingMainFrame()
        ? entry.requestedUrl
        : view.webContents.getURL();
      this.setLoadFailure(tabId, entry, {
        url:
          entry.loadFailure?.url ??
          entry.forwardedAddress?.requested ??
          (url || entry.requestedUrl),
        description: "ERR_RENDER_PROCESS_GONE",
      });
    });
    const contentsId = view.webContents.id;
    view.webContents.once("destroyed", () => {
      if (this.tabs.get(tabId) !== entry) return;
      this.release(tabId, entry, contentsId);
      for (const listener of this.closedListeners) listener(tabId);
    });
    for (const listener of this.createListeners) listener(tabId, view.webContents);

    view.webContents.on("will-navigate", (event, target) => {
      if (event.defaultPrevented) return;
      if (!this.addressResolver?.rewrites(workspaceId, target)) {
        entry.navigationRequest++;
        entry.forwardedAddress = null;
        return;
      }
      event.preventDefault();
      this.load(tabId, entry, target, "will-navigate");
    });

    if (!adopt) this.load(tabId, entry, url, "create");

    logger.debug(`[create] tab ${tabId} created (partition=${partition})`);
  }

  private adopt(openerTabId: string, opener: TabEntry, page: WebContents, url: string): void {
    const tabId = randomUUID();
    const unseen = this.headlessPages.has(opener.view.webContents);
    this.create({
      tabId,
      workspaceId: opener.workspaceId,
      url,
      partition: opener.partition,
      win: opener.win,
      adopt: page,
      ...(unseen ? { headless: AGENT_PAGE_SIZE } : {}),
    });
    if (!unseen) {
      this.unclaimed.add(tabId);
      setTimeout(() => {
        if (this.unclaimed.delete(tabId)) this.destroy({ tabId });
      }, UNCLAIMED_TAB_MS).unref();
    }
    for (const listener of this.openedListeners) listener(openerTabId, tabId, url);
  }

  onOpened(listener: (openerTabId: string, tabId: string, url: string) => void): () => void {
    this.openedListeners.add(listener);
    return () => this.openedListeners.delete(listener);
  }

  onCreate(listener: (tabId: string, contents: WebContents) => void): () => void {
    this.createListeners.add(listener);
    return () => this.createListeners.delete(listener);
  }

  setAddressResolver(resolver: BrowserAddressResolver | null): void {
    this.addressResolver = resolver;
  }

  onRefused(listener: (tabId: string, url: string, error: Error) => void): () => void {
    this.refusedListeners.add(listener);
    return () => this.refusedListeners.delete(listener);
  }

  onClosed(listener: (tabId: string) => void): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }

  onLoadFailure(listener: (tabId: string, failure: BrowserLoadFailure | null) => void): void {
    this.loadFailureListeners.add(listener);
  }

  protected setLoadFailure(
    tabId: string,
    entry: TabEntry,
    failure: BrowserLoadFailure | null,
  ): void {
    if (this.tabs.get(tabId) !== entry || (failure === null && entry.loadFailure === null)) return;
    entry.loadFailure = failure;
    entry.recoveryNavigationRequest = failure === null ? entry.navigationRequest : null;
    if (entry.active) this.restorePageVisibility(entry);
    for (const listener of this.loadFailureListeners) listener(tabId, failure);
  }

  protected load(tabId: string, entry: TabEntry, url: string, label: string): void {
    const request = ++entry.navigationRequest;
    entry.forwardedAddress = null;
    entry.requestedUrl = url;
    if (!isTabLoadAllowed(url)) {
      logger.warn(`[${label}] disallowed address in ${tabId}`);
      this.setLoadFailure(tabId, entry, { url, description: "ERR_DISALLOWED_URL_SCHEME" });
      return;
    }
    const isCurrent = () =>
      this.tabs.get(tabId) === entry &&
      entry.navigationRequest === request &&
      !entry.view.webContents.isDestroyed();
    const loadNow = (target: string) => {
      const previousFailure = entry.loadFailure;
      attemptLeave(entry.view.webContents, () => this.load(tabId, entry, url, label));
      entry.view.webContents.loadURL(target).catch((error: { code?: string; errno?: number }) => {
        if (!isCurrent() || error.errno === -3 || error.code === "ERR_ABORTED") return;
        logger.warn(
          `[${label}] loadURL failed for ${tabId}: ${error.code ?? error.errno ?? "unknown"}`,
        );
        if (
          entry.loadFailure !== previousFailure ||
          error.errno === -2 ||
          error.code === "ERR_FAILED" ||
          !error.code
        ) {
          return;
        }
        this.setLoadFailure(tabId, entry, {
          url,
          description: error.code,
          ...(typeof error.errno === "number" ? { code: error.errno } : {}),
        });
      });
    };
    const resolver = this.addressResolver;
    if (!resolver?.rewrites(entry.workspaceId, url)) {
      loadNow(url);
      return;
    }
    resolver.resolve(entry.workspaceId, url).then(
      (resolved) => {
        if (!isCurrent()) return;
        entry.forwardedAddress = { requested: url, target: resolved };
        loadNow(resolved);
      },
      (error: Error) => {
        if (!isCurrent()) return;
        logger.warn(`[${label}] forwarded address not opened in ${tabId}`);
        const { kind } = error as { kind?: unknown };
        const description =
          kind === "not-connected" ? "ERR_SSH_NOT_CONNECTED" : "ERR_PORT_FORWARD_FAILED";
        this.setLoadFailure(tabId, entry, { url, description });
        for (const listener of this.refusedListeners) listener(tabId, url, error);
      },
    );
  }

  destroy(args: { tabId: string }): void {
    const { tabId } = args;
    const entry = this.tabs.get(tabId);
    if (!entry) {
      logger.warn(`[destroy] unknown tabId: ${tabId}`);
      return;
    }

    const contents = entry.view.webContents as WebContents | undefined;
    this.release(tabId, entry, contents?.id);
    if (contents && !contents.isDestroyed()) contents.close();
    logger.debug(`[destroy] tab ${tabId} destroyed`);
  }

  protected release(tabId: string, entry: TabEntry, contentsId: number | undefined): void {
    this.tabs.delete(tabId);
    this.leaveUnseenHost(tabId, entry);
    for (const popup of this.takeUnseenPopups(tabId)) popup.destroy();
    this.snapshotTabs.delete(tabId);
    if (contentsId !== undefined) {
      this.permissionDeps?.promptManager.disposeByWebContents(contentsId);
    }

    const devtools = entry.devtoolsView;
    if (devtools !== null) {
      try {
        entry.win.contentView.removeChildView(devtools);
      } catch {}
      const devtoolsContents = devtools.webContents as WebContents | undefined;
      if (devtoolsContents && !devtoolsContents.isDestroyed()) devtoolsContents.close();
      entry.devtoolsView = null;
      entry.devtoolsOpen = false;
    }

    try {
      entry.win.contentView.removeChildView(entry.view);
    } catch (err) {
      const gone = entry.win.isDestroyed();
      logger[gone ? "debug" : "warn"](
        `[destroy] removeChildView failed for ${tabId}: ${(err as Error).message}`,
      );
    }
  }
}
