import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { BrowserWindow, Rectangle } from "electron";
import {
  ALLOW_CLIPBOARD,
  REFUSE_CLIPBOARD,
} from "../../../../../src/main/features/browser/clipboard-scripts";
import {
  createIpcPair,
  mockGetAllWebContents,
  mockIpcMain,
  resetInMemoryIpc,
  setupInMemoryRouter,
} from "../../../../helpers/ipc-pair";

let nextContentsId = 1000;
const image = { isEmpty: () => false, toJPEG: () => Buffer.alloc(2000) };

class FakeWebContents extends EventEmitter {
  readonly id = nextContentsId++;
  readonly session = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: () => {},
    webRequest: { onBeforeRequest: () => {} },
  });
  readonly capturePage = mock(async () => image);
  readonly frameScripts: string[] = [];
  readonly mainFrame = {
    framesInSubtree: [
      {
        isDestroyed: () => false,
        executeJavaScript: async (script: string) => void this.frameScripts.push(script),
      },
    ],
  };
  readonly insertCSS = mock(async (_css: string) => "scrollbar-style");
  readonly loadURL = mock(async (_url: string) => {});
  readonly reload = mock(() => {});
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  private destroyed = false;

  muted = false;
  readonly invalidate = mock(() => {});
  setAudioMuted(muted: boolean): void {
    this.muted = muted;
  }
  setWindowOpenHandler(): void {}
  setBackgroundThrottling(): void {}
  setDevToolsWebContents(): void {}
  openDevTools(): void {}
  closeDevTools(): void {}
  getZoomFactor(): number {
    return 1;
  }

  isLoading(): boolean {
    return true;
  }
  isLoadingMainFrame(): boolean {
    return false;
  }
  getURL(): string {
    return createArgs.url;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  close(): void {
    this.destroyed = true;
    this.emit("destroyed");
  }
}

class FakeWebContentsView {
  readonly webContents = new FakeWebContents();
  private bounds = { x: 0, y: 0, width: 0, height: 0 };
  visible = true;
  readonly placed: Rectangle[] = [];
  setVisible(visible: boolean): void {
    this.visible = visible;
  }
  getVisible(): boolean {
    return this.visible;
  }
  setBounds(bounds: Rectangle): void {
    this.bounds = bounds;
    this.placed.push(bounds);
  }
  getBounds(): Rectangle {
    return this.bounds;
  }
}

class FakeContentView {
  private readonly views: FakeWebContentsView[] = [];

  get children(): FakeWebContentsView[] {
    return [...this.views];
  }

  readonly addChildView = mock((view: FakeWebContentsView, index = this.views.length) => {
    const existing = this.views.indexOf(view);
    if (existing !== -1) this.views.splice(existing, 1);
    this.views.splice(index, 0, view);
  });

  readonly removeChildView = mock((view: FakeWebContentsView) => {
    const index = this.views.indexOf(view);
    if (index !== -1) this.views.splice(index, 1);
  });
}

class FakeBaseWindow {
  static readonly made: FakeBaseWindow[] = [];
  readonly contentView = new FakeContentView();
  destroyed = false;
  constructor(readonly options: Record<string, unknown>) {
    FakeBaseWindow.made.push(this);
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

const electron = await import("electron");
mock.module("electron", () => ({
  ...electron,
  BaseWindow: FakeBaseWindow,
  ipcMain: mockIpcMain,
  webContents: { getAllWebContents: mockGetAllWebContents },
  WebContentsView: FakeWebContentsView,
}));

const { BrowserTabRegistry } = await import("../../../../../src/main/features/browser/registry");
const { registerBrowserChannel } = await import("../../../../../src/main/features/browser/ipc");
const { CdpBrowserDriver } = await import("../../../../../src/main/features/cli/browser/driver");
const { unsettledText } = await import(
  "../../../../../src/main/features/cli/browser/driver-support"
);

const tabId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const viewId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const createArgs = {
  tabId,
  viewId,
  workspaceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  partition: "persist:test",
  url: "https://example.com",
};

describe("browser visibility IPC", () => {
  let registry: InstanceType<typeof BrowserTabRegistry>;
  let pair: ReturnType<typeof createIpcPair>;
  let contentView: FakeContentView;
  let page: FakeWebContentsView;

  function call(method: string, args: unknown) {
    return pair.window.ipc.call("browser", method, args);
  }

  function setActive(active: boolean) {
    return call("setActive", { tabId, viewId, active });
  }

  function snapshots() {
    return pair.sender.sent
      .filter(({ channel, args }) => channel === "ipc:event" && args[1] === "snapshot")
      .map(({ args }) => args[2]);
  }

  function browserDriver() {
    return new CdpBrowserDriver((id) => {
      const entry = registry.get(id);
      return (
        entry && {
          contents: entry.view.webContents,
          view: entry.view,
          host: entry.win,
          active: entry.active,
          loadFailure: entry.loadFailure,
        }
      );
    });
  }

  beforeEach(async () => {
    resetInMemoryIpc();
    await setupInMemoryRouter();
    contentView = new FakeContentView();
    registry = new BrowserTabRegistry();
    registerBrowserChannel(
      registry,
      undefined,
      (sender) =>
        ({
          contentView,
          isDestroyed: () => false,
          isVisible: () => true,
          isMinimized: () => false,
          webContents: { id: sender.id, getZoomFactor: () => 1 },
        }) as unknown as BrowserWindow,
    );
    pair = createIpcPair();
    Object.defineProperty(pair.sender, "id", { value: nextContentsId++ });
    await call("create", createArgs);
    page = registry.get(tabId)!.view as unknown as FakeWebContentsView;
    await setActive(true);
  });

  afterEach(() => {
    registry.disposeAll();
    resetInMemoryIpc();
  });

  test("a browser view only sends events to its owner and survives an older generation's destroy", async () => {
    const other = createIpcPair();
    Object.defineProperty(other.sender, "id", { value: nextContentsId++ });
    page.webContents.emit("focus");
    expect(pair.sender.sent).toContainEqual({
      channel: "ipc:event",
      args: ["browser", "focused", { tabId, viewId }],
    });
    expect(other.sender.sent).toEqual([]);

    const replacement = crypto.randomUUID();
    await call("create", { ...createArgs, viewId: replacement });
    await call("destroy", { tabId, viewId });
    await other.window.ipc.call("browser", "destroy", { tabId, viewId: replacement });
    const current = registry.get(tabId)?.view as unknown as FakeWebContentsView;
    expect(current).toBeDefined();
    expect(current).not.toBe(page);
    current.webContents.emit("focus");
    expect(pair.sender.sent.at(-1)).toEqual({
      channel: "ipc:event",
      args: ["browser", "focused", { tabId, viewId: replacement }],
    });
  });

  test("closes a partially initialized view and allows a fresh create", async () => {
    let failedContents: { isDestroyed(): boolean } | undefined;
    const stopFailing = registry.onCreate((_tabId, contents) => {
      failedContents = contents;
      throw new Error("setup failed");
    });
    const failedViewId = crypto.randomUUID();
    expect(await call("create", { ...createArgs, viewId: failedViewId })).toMatchObject({
      ok: false,
      kind: "browser-create-failed",
    });
    expect(failedContents?.isDestroyed()).toBe(true);
    expect(registry.get(tabId)).toBeUndefined();

    stopFailing();
    const retryViewId = crypto.randomUUID();
    expect(await call("create", { ...createArgs, viewId: retryViewId })).toMatchObject({
      ok: true,
    });
    await call("destroy", { tabId, viewId: failedViewId });
    await call("setActive", { tabId, viewId: retryViewId, active: true });
    expect(contentView.children).toContain(registry.get(tabId)?.view);
  });

  test("reports native bounds independently of attachment and visibility", async () => {
    const driver = browserDriver();
    expect(driver.viewState("missing-tab")).toEqual({ visible: false, bounds: null });
    expect(driver.viewState(tabId)).toEqual({
      visible: false,
      bounds: { x: 0, y: 0, width: 0, height: 0 },
    });
    const bounds = { x: 92, y: 64, width: 800, height: 400 };
    await call("setBounds", { tabId, viewId, ...bounds });
    expect(driver.viewState(tabId)).toEqual({ visible: true, bounds });
    contentView.removeChildView(page);
    expect(driver.viewState(tabId)).toEqual({ visible: false, bounds });
    contentView.addChildView(page);
    await call("suspendAll", { captureSnapshot: false });
    expect(driver.viewState(tabId)).toEqual({ visible: false, bounds });
    await call("resumeAll", {});
    expect(driver.viewState(tabId)).toEqual({ visible: true, bounds });
    await setActive(false);
    expect(driver.viewState(tabId)).toEqual({ visible: false, bounds });
  });

  test("restores a detached page and DevTools when they attach after resume", async () => {
    await call("openDevTools", { tabId });
    const devTools = registry.get(tabId)!.devtoolsView as unknown as FakeWebContentsView;
    await call("suspendAll", { captureSnapshot: true });
    expect(page.visible).toBe(false);
    expect(devTools.visible).toBe(false);
    expect(snapshots()).toEqual([{ kind: "set", tabId, viewId, dataUrl: expect.any(String) }]);

    await setActive(false);
    await call("resumeAll", {});
    expect(contentView.children).toEqual([]);

    await setActive(true);
    expect(contentView.children).toEqual([page, devTools]);
    expect(page.visible).toBe(true);
    expect(devTools.visible).toBe(true);
    expect(snapshots().at(-1)).toEqual({ kind: "cleared", tabId, viewId });
  });

  test("restores DevTools reopened after it was closed while suspended", async () => {
    await call("openDevTools", { tabId });
    const devTools = registry.get(tabId)!.devtoolsView as unknown as FakeWebContentsView;
    await call("suspendAll", { captureSnapshot: false });
    await call("openDevTools", { tabId });
    await call("resumeAll", {});
    await call("openDevTools", { tabId });
    expect(contentView.children).toContain(devTools);
    expect(devTools.visible).toBe(true);
  });

  test("resumes before a pending capture completes without hiding or publishing a snapshot", async () => {
    const capture = Promise.withResolvers<typeof image>();
    page.webContents.capturePage.mockReturnValueOnce(capture.promise);
    const suspended = call("suspendAll", { captureSnapshot: true });
    expect(page.webContents.capturePage).toHaveBeenCalledTimes(1);
    await call("resumeAll", {});
    capture.resolve(image);
    await suspended;

    expect(page.visible).toBe(true);
    expect(snapshots()).not.toContainEqual(expect.objectContaining({ kind: "set" }));
  });

  test("uses the current overlay state when a tab attaches before the first capture completes", async () => {
    const capture = Promise.withResolvers<typeof image>();
    page.webContents.capturePage.mockReturnValueOnce(capture.promise);
    const suspended = call("suspendAll", { captureSnapshot: true });
    await setActive(false);
    await setActive(true);
    expect(page.visible).toBe(false);

    await call("resumeAll", {});
    await call("suspendAll", { captureSnapshot: false });
    capture.resolve(image);
    await suspended;
    expect(page.visible).toBe(false);
    expect(snapshots()).not.toContainEqual(expect.objectContaining({ kind: "set" }));

    await call("resumeAll", {});
    expect(page.visible).toBe(true);
  });

  test("discards a pending snapshot when the tab is recreated under the same ID", async () => {
    const capture = Promise.withResolvers<typeof image>();
    page.webContents.capturePage.mockReturnValueOnce(capture.promise);
    const suspended = call("suspendAll", { captureSnapshot: true });
    await call("destroy", { tabId, viewId });
    await call("create", createArgs);
    await setActive(true);
    capture.resolve(image);
    await suspended;
    await call("resumeAll", {});

    expect(snapshots()).not.toContainEqual(expect.objectContaining({ kind: "set" }));
  });

  test("shows only main-frame failures and keeps the native view hidden until a successful retry", async () => {
    const url = "https://example.com/failed";
    page.webContents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", url, false);
    page.webContents.emit("did-fail-load", {}, -3, "ERR_ABORTED", url, true);
    expect(registry.get(tabId)?.loadFailure).toBeNull();
    expect(page.visible).toBe(true);

    page.webContents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", url, true);
    const failure = { url, description: "ERR_NAME_NOT_RESOLVED", code: -105 };
    expect(registry.get(tabId)?.loadFailure).toEqual(failure);
    expect(pair.sender.sent).toContainEqual({
      channel: "ipc:event",
      args: ["browser", "loadFailureChanged", { tabId, viewId, failure }],
    });
    expect(page.visible).toBe(false);

    await call("suspendAll", { captureSnapshot: false });
    await setActive(false);
    await call("resumeAll", {});
    await setActive(true);
    expect(page.visible).toBe(false);

    const driver = browserDriver();
    await expect(driver.snapshot(tabId, { maxLines: 10 })).rejects.toThrow(
      `Could not load ${url}: ERR_NAME_NOT_RESOLVED`,
    );
    const settled = driver.settle(tabId);
    page.webContents.emit("did-stop-loading");
    await expect(settled).rejects.toThrow(`Could not load ${url}: ERR_NAME_NOT_RESOLVED`);
    await call("reload", { tabId });
    expect(page.webContents.loadURL).toHaveBeenLastCalledWith(url);
    expect(page.visible).toBe(false);
    page.webContents.emit("did-navigate", {}, url, 200, "OK");
    expect(registry.get(tabId)?.loadFailure).toBeNull();
    expect(page.visible).toBe(true);
  });

  test("reattaches the recovered page at its original position and restores its bounds", async () => {
    const bounds = { x: 92, y: 64, width: 800, height: 400 };
    await call("setBounds", { tabId, viewId, ...bounds });
    await call("openDevTools", { tabId });
    const devTools = registry.get(tabId)!.devtoolsView as unknown as FakeWebContentsView;
    page.webContents.emit(
      "did-fail-load",
      {},
      -102,
      "ERR_CONNECTION_REFUSED",
      createArgs.url,
      true,
    );
    page.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    contentView.addChildView.mockClear();
    contentView.removeChildView.mockClear();

    page.webContents.emit("did-navigate", {}, createArgs.url, 200, "OK");

    expect(contentView.removeChildView).toHaveBeenCalledWith(page);
    expect(contentView.addChildView).toHaveBeenCalledWith(page, 0);
    expect(contentView.children).toEqual([page, devTools]);
    expect(page.getBounds()).toEqual(bounds);
    expect(page.visible).toBe(true);

    const updatedBounds = { ...bounds, width: 750 };
    await call("setBounds", { tabId, viewId, ...updatedBounds });
    page.setBounds(bounds);
    contentView.addChildView.mockClear();
    contentView.removeChildView.mockClear();

    page.webContents.emit("did-finish-load");
    page.webContents.emit("did-finish-load");

    expect(contentView.removeChildView).toHaveBeenCalledTimes(1);
    expect(contentView.addChildView).toHaveBeenCalledTimes(1);
    expect(contentView.children).toEqual([page, devTools]);
    expect(page.getBounds()).toEqual(updatedBounds);
  });

  test("does not reattach at load completion after a newer or ordinary navigation", () => {
    const { url } = createArgs;
    page.webContents.emit("did-fail-load", {}, -102, "", url, true);
    page.webContents.emit("did-navigate", {}, url, 200, "OK");
    contentView.addChildView.mockClear();
    contentView.removeChildView.mockClear();

    page.webContents.emit("did-start-navigation", {
      url,
      isMainFrame: true,
      isSameDocument: false,
    });
    page.webContents.emit("did-finish-load");
    page.webContents.emit("did-navigate", {}, url, 200, "OK");
    page.webContents.emit("did-finish-load");

    expect(contentView.removeChildView).not.toHaveBeenCalled();
    expect(contentView.addChildView).not.toHaveBeenCalled();
  });

  test("does not reattach at load completion when another address request is pending", async () => {
    const { url } = createArgs;
    page.webContents.emit("did-fail-load", {}, -102, "", url, true);
    page.webContents.emit("did-navigate", {}, url, 200, "OK");
    contentView.addChildView.mockClear();
    contentView.removeChildView.mockClear();

    await call("navigate", { tabId, url: `${url}/next` });
    page.webContents.emit("did-finish-load");

    expect(contentView.removeChildView).not.toHaveBeenCalled();
    expect(contentView.addChildView).not.toHaveBeenCalled();
  });

  test.each([
    "failed",
    "inactive",
    "suspended",
  ] as const)("does not reattach at load completion when the page is %s", async (state) => {
    const { url } = createArgs;
    page.webContents.emit("did-fail-load", {}, -102, "", url, true);
    page.webContents.emit("did-navigate", {}, url, 200, "OK");
    if (state === "failed") page.webContents.emit("did-fail-load", {}, -102, "", url, true);
    if (state === "inactive") await setActive(false);
    if (state === "suspended") await call("suspendAll", { captureSnapshot: false });
    contentView.addChildView.mockClear();
    contentView.removeChildView.mockClear();

    page.webContents.emit("did-finish-load");

    expect(contentView.removeChildView).not.toHaveBeenCalled();
    expect(contentView.addChildView).not.toHaveBeenCalled();
  });

  test("resume restores a recovered page and keeps a failed page hidden", async () => {
    const bounds = { x: 92, y: 64, width: 800, height: 400 };
    await call("setBounds", { tabId, viewId, ...bounds });
    page.webContents.emit(
      "did-fail-load",
      {},
      -102,
      "ERR_CONNECTION_REFUSED",
      createArgs.url,
      true,
    );
    contentView.addChildView.mockClear();
    contentView.removeChildView.mockClear();

    await call("suspendAll", { captureSnapshot: false });
    await call("resumeAll", {});
    expect(page.visible).toBe(false);
    expect(contentView.addChildView).not.toHaveBeenCalled();
    expect(contentView.removeChildView).not.toHaveBeenCalled();

    await call("suspendAll", { captureSnapshot: false });
    page.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    page.webContents.emit("did-navigate", {}, createArgs.url, 200, "OK");
    expect(registry.get(tabId)?.loadFailure).toBeNull();
    expect(page.visible).toBe(false);
    expect(contentView.addChildView).not.toHaveBeenCalled();
    expect(contentView.removeChildView).not.toHaveBeenCalled();

    await call("resumeAll", {});
    expect(contentView.removeChildView).toHaveBeenCalledWith(page);
    expect(contentView.addChildView).toHaveBeenCalledWith(page, 0);
    expect(page.getBounds()).toEqual(bounds);
    expect(page.visible).toBe(true);
  });

  test("a failed refresh retains the error through retry and clears it on an HTTP response", async () => {
    const { url } = createArgs;
    await call("reload", { tabId });
    expect(page.webContents.reload).toHaveBeenCalledTimes(1);
    page.webContents.emit("did-fail-load", {}, -102, "", url, true);
    const failure = { url, description: "NET_ERROR_-102", code: -102 };
    expect(registry.get(tabId)?.loadFailure).toEqual(failure);
    expect(page.visible).toBe(false);

    await call("reload", { tabId });
    page.webContents.emit("did-start-loading");
    expect(registry.get(tabId)?.loadFailure).toEqual(failure);
    expect(pair.sender.sent.at(-1)?.args).toEqual([
      "browser",
      "loadingChanged",
      { tabId, viewId, isLoading: true },
    ]);
    page.webContents.emit("did-navigate", {}, url, 404, "Not Found");
    page.webContents.emit("did-stop-loading");
    expect(registry.get(tabId)?.loadFailure).toBeNull();
    expect(page.visible).toBe(true);
    expect(pair.sender.sent.at(-1)?.args).toEqual([
      "browser",
      "loadingChanged",
      { tabId, viewId, isLoading: false },
    ]);
  });

  test("uses a specific loadURL rejection when no failure event arrives", async () => {
    const url = "https://example.com/fail";
    page.webContents.loadURL.mockRejectedValueOnce(Object.assign(new Error(), { errno: -3 }));
    await call("navigate", { tabId, url });
    expect(registry.get(tabId)?.loadFailure).toBeNull();

    page.webContents.loadURL.mockRejectedValueOnce(
      Object.assign(new Error(), { code: "ERR_FAILED", errno: -2 }),
    );
    await call("navigate", { tabId, url });
    expect(registry.get(tabId)?.loadFailure).toBeNull();

    page.webContents.loadURL.mockRejectedValueOnce(
      Object.assign(new Error(), { code: "ERR_CONNECTION_REFUSED", errno: -102 }),
    );
    await call("navigate", { tabId, url });
    expect(registry.get(tabId)?.loadFailure).toEqual({
      url,
      description: "ERR_CONNECTION_REFUSED",
      code: -102,
    });
    expect(page.visible).toBe(false);
  });

  test("shows renderer termination in the tab and CLI and allows reopening the page", async () => {
    const { url } = createArgs;
    page.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
    const failure = { url, description: "ERR_RENDER_PROCESS_GONE" };
    expect(registry.get(tabId)?.loadFailure).toEqual(failure);
    expect(pair.sender.sent.at(-1)?.args).toEqual([
      "browser",
      "loadFailureChanged",
      { tabId, viewId, failure },
    ]);
    expect(page.visible).toBe(false);
    const driver = browserDriver();
    await expect(driver.snapshot(tabId, { maxLines: 10 })).rejects.toThrow(
      `Page stopped at ${url}`,
    );
    await call("reload", { tabId });
    expect(page.webContents.loadURL).toHaveBeenLastCalledWith(url);
    page.webContents.emit("did-navigate", {}, url, 200, "OK");
    expect(registry.get(tabId)?.loadFailure).toBeNull();
    expect(page.visible).toBe(true);
  });

  test("forgets a page that closed itself, closes its tab and still drives the others", async () => {
    page.webContents.close();
    expect(registry.get(tabId)).toBeUndefined();
    expect(contentView.children).not.toContain(page);
    expect(pair.sender.sent.at(-1)?.args).toEqual(["browser", "closed", { tabId, viewId }]);
    const driver = browserDriver();
    expect(driver.viewState(tabId)).toEqual({ visible: false, bounds: null });
    await expect(driver.snapshot(tabId, { maxLines: 10 })).rejects.toThrow("has no page yet");
    expect(() => registry.disposeWindow(pair.sender.id)).not.toThrow();

    const reopened = crypto.randomUUID();
    expect(await call("create", { ...createArgs, viewId: reopened })).toMatchObject({ ok: true });
    expect(registry.get(tabId)?.view).not.toBe(page);
  });

  test("says what keeps a page from settling", () => {
    const dialog = { type: "alert", message: "blocked", url: createArgs.url };
    expect(unsettledText(dialog, true)).toContain('shows an alert dialog: "blocked"');
    expect(unsettledText(undefined, true)).toBe("The page was still loading after 15 s.");
    expect(unsettledText(undefined, false)).toBeNull();
  });

  test("retries the original SSH address after a forward or forwarded load fails", async () => {
    const url = "http://localhost:3000/";
    const target = "http://localhost:3001/";
    const resolve = mock(async () => target);
    resolve.mockRejectedValueOnce(Object.assign(new Error("offline"), { kind: "not-connected" }));
    registry.setAddressResolver({ rewrites: () => true, resolve });
    await call("navigate", { tabId, url });
    expect(registry.get(tabId)?.loadFailure).toEqual({ url, description: "ERR_SSH_NOT_CONNECTED" });

    await call("reload", { tabId });
    expect(page.webContents.loadURL).toHaveBeenLastCalledWith(target);
    page.webContents.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", target, true);
    expect(registry.get(tabId)?.loadFailure).toEqual({
      url,
      description: "ERR_CONNECTION_REFUSED",
      code: -102,
    });
    await call("reload", { tabId });
    expect(resolve).toHaveBeenLastCalledWith(createArgs.workspaceId, url);
  });

  test("ignores a forward failure superseded by a newer navigation", async () => {
    const forward = Promise.withResolvers<string>();
    registry.setAddressResolver({
      rewrites: (_workspaceId, url) => url.startsWith("http://localhost"),
      resolve: () => forward.promise,
    });
    await call("navigate", { tabId, url: "http://localhost:3000/" });
    await call("navigate", { tabId, url: "https://example.com/new" });
    forward.reject(new Error("offline"));
    await Promise.resolve();
    expect(registry.get(tabId)?.loadFailure).toBeNull();
    expect(page.visible).toBe(true);
  });
});

describe("browser tabs in two windows", () => {
  function hostWindow(id: number) {
    const contentView = new FakeContentView();
    const win = {
      contentView,
      webContents: { id, getZoomFactor: () => 1 },
    } as unknown as BrowserWindow;
    return { win, contentView };
  }

  test("each tab shows in the window that opened it, hides with its overlay, and goes with it", async () => {
    const registry = new BrowserTabRegistry();
    const first = hostWindow(nextContentsId++);
    const second = hostWindow(nextContentsId++);
    const open = (id: string, host: ReturnType<typeof hostWindow>) => {
      registry.create({ ...createArgs, tabId: id, win: host.win });
      registry.setActive({ tabId: id, active: true });
      return registry.get(id)!.view as unknown as FakeWebContentsView;
    };
    const a = open("tab-in-first", first);
    const b = open("tab-in-second", second);
    try {
      expect(first.contentView.children).toEqual([a]);
      expect(second.contentView.children).toEqual([b]);

      await registry.suspendAll({ captureSnapshot: false, windowId: first.win.webContents.id });
      expect(a.visible).toBe(false);
      expect(b.visible).toBe(true);
      expect(registry.resumeAll(second.win.webContents.id)).toEqual([]);
      expect(a.visible).toBe(false);
      registry.resumeAll(first.win.webContents.id);
      expect(a.visible).toBe(true);

      registry.disposeWindow(first.win.webContents.id);
      expect(registry.get("tab-in-first")).toBeUndefined();
      expect(registry.get("tab-in-second")).toBeDefined();
      expect(second.contentView.children).toEqual([b]);
    } finally {
      registry.disposeAll();
    }
  });

  test("a headless tab draws unseen and unheard until it is put in the tab bar", () => {
    const registry = new BrowserTabRegistry();
    const first = hostWindow(nextContentsId++);
    const second = hostWindow(nextContentsId++);
    registry.create({ ...createArgs, tabId: "shown", win: first.win });
    registry.setActive({ tabId: "shown", active: true });
    FakeBaseWindow.made.length = 0;
    registry.create({
      ...createArgs,
      tabId: "unseen",
      partition: "agent-browser-unseen",
      win: first.win,
      headless: { width: 1280, height: 800 },
    });
    const shown = registry.get("shown")!.view as unknown as FakeWebContentsView;
    const unseen = registry.get("unseen")!.view as unknown as FakeWebContentsView;
    const [host] = FakeBaseWindow.made;
    try {
      expect(host?.options).toMatchObject({ show: false, focusable: false, width: 1280 });
      expect(host?.contentView.children).toEqual([unseen]);
      expect(first.contentView.children).toEqual([shown]);
      expect(unseen.getBounds()).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
      expect(unseen.webContents.muted).toBe(true);
      expect(shown.webContents.muted).toBe(false);
      expect(registry.holdForCapture("unseen")).toBe(true);
      expect(shown.webContents.frameScripts).toEqual([]);
      expect(unseen.webContents.frameScripts).toEqual([REFUSE_CLIPBOARD]);

      expect(registry.showInWindow("unseen", second.win)).toBe(true);
      expect(host?.contentView.children).toEqual([]);
      expect(host?.destroyed).toBe(true);
      expect(unseen.webContents.muted).toBe(false);
      expect(unseen.webContents.frameScripts.at(-1)).toBe(ALLOW_CLIPBOARD);
      expect(unseen.getBounds()).toEqual({ x: 0, y: 0, width: 0, height: 0 });
      expect(registry.showInWindow("unseen", second.win)).toBe(false);
    } finally {
      registry.disposeAll();
    }
  });

  test("a headless tab's window goes with the tab", () => {
    const registry = new BrowserTabRegistry();
    const first = hostWindow(nextContentsId++);
    FakeBaseWindow.made.length = 0;
    registry.create({
      ...createArgs,
      tabId: "unseen",
      win: first.win,
      headless: { width: 1280, height: 800 },
    });
    registry.destroy({ tabId: "unseen" });
    expect(FakeBaseWindow.made.map((host) => host.destroyed)).toEqual([true]);
  });

  test("each page of a headless tab is made to draw, and the first gets a surface", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    const registry = new BrowserTabRegistry();
    const first = hostWindow(nextContentsId++);
    registry.create({
      ...createArgs,
      tabId: "unseen",
      win: first.win,
      headless: { width: 1280, height: 800 },
    });
    const unseen = registry.get("unseen")!.view as unknown as FakeWebContentsView;
    const host = FakeBaseWindow.made.at(-1)!;
    const onePixel = { x: 0, y: 0, width: 1, height: 1 };
    try {
      unseen.webContents.capturePage.mockClear();
      host.contentView.addChildView.mockClear();
      unseen.placed.length = 0;
      unseen.webContents.emit("did-navigate");
      expect(unseen.webContents.capturePage).toHaveBeenCalledWith(onePixel, { stayHidden: true });
      expect(host.contentView.addChildView).not.toHaveBeenCalled();

      unseen.webContents.emit("dom-ready");
      expect(host.contentView.removeChildView).toHaveBeenCalledWith(unseen);
      expect(host.contentView.addChildView).toHaveBeenCalledTimes(1);
      expect(host.contentView.children).toEqual([unseen]);
      unseen.webContents.emit("dom-ready");
      expect(host.contentView.addChildView).toHaveBeenCalledTimes(1);
      expect(unseen.placed).toEqual([]);

      registry.showInWindow("unseen", first.win);
      unseen.webContents.capturePage.mockClear();
      unseen.webContents.emit("did-finish-load");
      expect(unseen.webContents.capturePage).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, "platform", platform);
      registry.disposeAll();
    }
  });

  test("off macOS the first page of a headless tab gets its surface from a change of width before its scripts run", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    const registry = new BrowserTabRegistry();
    const first = hostWindow(nextContentsId++);
    registry.create({
      ...createArgs,
      tabId: "unseen",
      win: first.win,
      headless: { width: 1280, height: 800 },
    });
    const unseen = registry.get("unseen")!.view as unknown as FakeWebContentsView;
    const host = FakeBaseWindow.made.at(-1)!;
    try {
      host.contentView.addChildView.mockClear();
      unseen.placed.length = 0;
      unseen.webContents.emit("did-navigate");
      expect(host.contentView.addChildView).not.toHaveBeenCalled();
      expect(unseen.placed).toEqual([
        { x: 0, y: 0, width: 1279, height: 800 },
        { x: 0, y: 0, width: 1280, height: 800 },
      ]);
      unseen.webContents.emit("dom-ready");
      unseen.webContents.emit("did-navigate");
      expect(unseen.placed).toHaveLength(2);
    } finally {
      Object.defineProperty(process, "platform", platform);
      registry.disposeAll();
    }
  });

  test("a headless tab's popups stay hidden and silent, show with the tab, and close with it", () => {
    const registry = new BrowserTabRegistry();
    const first = hostWindow(nextContentsId++);
    const popupOf = (id: string) => {
      const popup = Object.assign(new EventEmitter(), {
        webContents: new FakeWebContents(),
        shown: false,
        destroyed: false,
        show() {
          popup.shown = true;
        },
        destroy() {
          popup.destroyed = true;
        },
        isDestroyed: () => popup.destroyed,
      });
      const page = registry.get(id)!.view as unknown as FakeWebContentsView;
      page.webContents.emit("did-create-window", popup);
      return popup;
    };
    const open = (id: string) =>
      registry.create({
        ...createArgs,
        tabId: id,
        win: first.win,
        headless: { width: 1280, height: 800 },
      });
    try {
      open("shown-later");
      open("closed");
      const kept = popupOf("shown-later");
      const dropped = popupOf("closed");
      expect(kept.webContents.muted).toBe(true);

      registry.showInWindow("shown-later", first.win);
      expect(kept.shown).toBe(true);
      expect(kept.webContents.muted).toBe(false);
      expect(popupOf("shown-later").webContents.muted).toBe(false);

      registry.destroy({ tabId: "closed" });
      expect(dropped.destroyed).toBe(true);
      expect(kept.destroyed).toBe(false);
    } finally {
      registry.disposeAll();
    }
  });
});
