import { BaseWindow, type WebContents } from "electron";
import { attemptLeave } from "../../browser/leave-guard";
import { CliError } from "../context";
import { type ConsoleLog, watchConsole } from "./console-log";
import type { PageDialog } from "./dialog";
import { DrivenTabs, saveCommandDownload } from "./downloads";
import {
  type ActionResult,
  ANSWER_MS,
  ATTACH_ANSWER_MS,
  type BrowserPage,
  type BrowserViewState,
  CLEANUP_MS,
  DialogShown,
  DRAW_MS,
  delay,
  type EvaluateResult,
  HIDDEN_SIZE,
  NETWORK_BUFFERS,
  OBJECT_GROUP,
  type OpenedPage,
  type PageDownload,
  type PageMark,
  PageSilent,
  type PickControl,
  type TabState,
  WAIT_POLL_MS,
} from "./driver-support";
import { NetworkLog } from "./network-log";
import type { PickedElement } from "./pick";

export abstract class CdpDriverBase {
  protected readonly states = new WeakMap<WebContents, TabState>();

  protected readonly consoles = new Map<string, { contents: WebContents; log: ConsoleLog }>();

  protected readonly mainFrames = new WeakMap<WebContents, string>();

  protected readonly picking = new Map<string, PickControl>();

  protected readonly downloads = new WeakMap<WebContents, PageDownload>();

  protected readonly uncommitted = new WeakSet<WebContents>();

  protected readonly driven = new DrivenTabs<WebContents>();

  protected readonly navigations = new WeakMap<WebContents, number>();

  protected readonly dialogs = new WeakMap<WebContents, PageDialog>();

  protected readonly opened = new WeakMap<WebContents, Set<() => void>>();

  protected readonly unanswered = new WeakSet<WebContents>();

  protected readonly enabling = new WeakMap<WebContents, Promise<unknown>>();

  protected readonly networks = new WeakMap<WebContents, NetworkLog>();

  protected readonly choosers = new WeakMap<WebContents, number>();

  protected readonly watched = new WeakSet<WebContents>();

  protected readonly downloadSessions = new WeakSet<Electron.Session>();

  protected readonly openedPages = new WeakMap<WebContents, readonly OpenedPage[]>();

  protected readonly frameSessions = new WeakMap<WebContents, Map<string, string>>();

  constructor(
    protected readonly pageOf: (tabId: string) => BrowserPage | undefined,
    protected readonly mac = process.platform === "darwin",
  ) {}

  viewState(tabId: string): BrowserViewState {
    const page = this.pageOf(tabId);
    if (!page || page.contents.isDestroyed() || page.host.isDestroyed()) {
      return { visible: false, bounds: null };
    }
    const { active, host, view } = page;
    const bounds = view.getBounds();
    return {
      visible:
        active &&
        host.isVisible() &&
        !host.isMinimized() &&
        host.contentView.children.includes(view) &&
        view.getVisible() &&
        bounds.width > 0 &&
        bounds.height > 0,
      bounds,
    };
  }

  watch(tabId: string, contents: WebContents): void {
    this.consoles.set(tabId, { contents, log: watchConsole(contents) });
    this.networks.set(contents, new NetworkLog());
    try {
      this.attachNow(contents);
    } catch {}
    contents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      this.downloads.delete(contents);
      this.uncommitted.add(contents);
      this.navigations.set(contents, (this.navigations.get(contents) ?? 0) + 1);
    });
    contents.on("did-navigate", () => this.uncommitted.delete(contents));
    this.watched.add(contents);
    const session = contents.session;
    if (!this.downloadSessions.has(session)) {
      this.downloadSessions.add(session);
      session.on("will-download", (_event, item, from) => this.noteDownload(item, from));
    }
    contents.once("destroyed", () => {
      this.watched.delete(contents);
      if (this.consoles.get(tabId)?.contents === contents) this.consoles.delete(tabId);
    });
  }

  protected noteDownload(item: Electron.DownloadItem, from: WebContents | undefined): void {
    if (!from || !this.watched.has(from)) return;
    const file = this.driven.drives(from) ? saveCommandDownload(item) : item.getFilename();
    this.downloads.set(from, { url: item.getURL(), file, type: item.getMimeType() });
  }

  noteOpened(openerTabId: string, page: OpenedPage): void {
    const opener = this.pageOf(openerTabId)?.contents;
    if (opener) this.openedPages.set(opener, [...(this.openedPages.get(opener) ?? []), page]);
  }

  protected contents(tabId: string): WebContents {
    const page = this.pageOf(tabId);
    if (!page || page.contents.isDestroyed()) {
      throw new CliError('the browser tab has no page yet; show it once with "nexus tab show"');
    }
    if (page.contents.isCrashed())
      throw new CliError("the browser tab's page has crashed; reload it");
    if (!page.active) {
      const bounds = page.view.getBounds();
      if (bounds.width === 0 || bounds.height === 0)
        page.view.setBounds({ x: 0, y: 0, ...HIDDEN_SIZE });
    }
    return page.contents;
  }

  protected state(contents: WebContents): TabState {
    let state = this.states.get(contents);
    if (!state) {
      const created: TabState = { refs: new Map(), loads: 0, snapshotLoads: 0 };
      contents.on("did-navigate", () => {
        created.loads += 1;
      });
      this.states.set(contents, created);
      state = created;
    }
    return state;
  }

  protected async send<T>(
    contents: WebContents,
    method: string,
    params: object = {},
    ms: number = ANSWER_MS,
    session?: string,
  ): Promise<T> {
    await this.attach(contents);
    if (method !== "Page.handleJavaScriptDialog") this.noDialog(contents);
    const work =
      session === undefined
        ? contents.debugger.sendCommand(method, params)
        : contents.debugger.sendCommand(method, params, session);
    const settled = await this.unlessOpened(contents, work, ms);
    if ("done" in settled) return settled.done as T;
    if ("silent" in settled) throw new PageSilent(ms);
    const dialog = this.dialogs.get(contents);
    if (!dialog) return (await work) as T;
    throw new DialogShown(dialog);
  }

  protected async attach(contents: WebContents): Promise<void> {
    this.attachNow(contents);
    const enabling = this.enabling.get(contents);
    if (enabling && this.unanswered.has(contents)) {
      await Promise.race([enabling, delay(ATTACH_ANSWER_MS)]);
    }
    if (this.unanswered.has(contents)) {
      throw new CliError(
        "the page does not answer: it may show a dialog it opened before it was driven, which only the app can answer; answer it there and try again",
      );
    }
  }

  protected attachNow(contents: WebContents): void {
    const debug = contents.debugger;
    if (debug.isAttached()) return;
    try {
      debug.attach("1.3");
    } catch (error) {
      throw new CliError(`cannot drive this browser tab: ${(error as Error).message}`);
    }
    if (!this.networks.has(contents)) this.networks.set(contents, new NetworkLog());
    this.listen(contents);
    this.unanswered.add(contents);
    const enabling = debug.sendCommand("Page.enable").then(
      () => this.unanswered.delete(contents),
      () => this.unanswered.delete(contents),
    );
    this.enabling.set(contents, enabling);
    debug.sendCommand("Page.getFrameTree").then(
      (res: { frameTree?: { frame?: { id?: string } } }) => {
        if (res.frameTree?.frame?.id) this.mainFrames.set(contents, res.frameTree.frame.id);
      },
      () => {},
    );
    debug.sendCommand("Network.enable", NETWORK_BUFFERS).catch(() => {});
  }

  protected listen(contents: WebContents): void {
    const debug = contents.debugger;
    const onMessage = (_event: unknown, method: string, params: Record<string, unknown>) => {
      if (method === "Target.attachedToTarget" || method === "Target.detachedFromTarget") {
        this.noteTarget(contents, method, params);
      } else if (method === "Page.frameRequestedNavigation") {
        this.noteLeaving(contents, params);
      } else if (method === "Page.javascriptDialogOpening") {
        if (params.type === "beforeunload") return;
        this.dialogs.set(contents, {
          type: String(params.type),
          message: String(params.message ?? ""),
          url: String(params.url ?? ""),
        });
        for (const waiter of this.opened.get(contents) ?? []) waiter();
      } else if (method === "Page.javascriptDialogClosed") {
        this.dialogs.delete(contents);
      } else if (method === "Page.fileChooserOpened") {
        this.choosers.set(contents, Number(params.backendNodeId));
      } else if (method.startsWith("Network.")) {
        this.networks.get(contents)?.handle(method, params);
      }
    };
    debug.on("message", onMessage);
    debug.once("detach", () => {
      debug.removeListener("message", onMessage);
      this.dialogs.delete(contents);
      this.unanswered.delete(contents);
    });
  }

  protected noteLeaving(contents: WebContents, params: Record<string, unknown>): void {
    const { frameId, url, reason, disposition } = params;
    if (disposition !== "currentTab" || typeof url !== "string") return;
    if (reason === "formSubmissionPost" || reason === "reload") return;
    if (frameId !== this.mainFrames.get(contents)) return;
    attemptLeave(contents, () => {
      contents.debugger
        .sendCommand("Runtime.evaluate", {
          expression: `location.assign(${JSON.stringify(url)})`,
          userGesture: true,
        })
        .catch(() => {});
    });
  }

  protected noteTarget(
    contents: WebContents,
    method: string,
    params: Record<string, unknown>,
  ): void {
    let sessions = this.frameSessions.get(contents);
    if (!sessions) {
      sessions = new Map();
      this.frameSessions.set(contents, sessions);
    }
    const session = String(params.sessionId ?? "");
    if (method === "Target.attachedToTarget") {
      const target = params.targetInfo as { targetId?: unknown; type?: unknown } | undefined;
      if (target?.type === "iframe" && typeof target.targetId === "string" && session) {
        sessions.set(target.targetId, session);
      }
      return;
    }
    for (const [frame, known] of sessions) if (known === session) sessions.delete(frame);
  }

  protected async unlessOpened<T>(
    contents: WebContents,
    work: Promise<T>,
    ms: number,
  ): Promise<{ done: T } | { opened: true } | { silent: true }> {
    work.catch(() => {});
    let waiters = this.opened.get(contents);
    if (!waiters) {
      waiters = new Set();
      this.opened.set(contents, waiters);
    }
    const set = waiters;
    let wake: () => void = () => {};
    const opened = new Promise<{ opened: true }>((resolve) => {
      wake = () => resolve({ opened: true });
    });
    set.add(wake);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silent = new Promise<{ silent: true }>((resolve) => {
      timer = setTimeout(() => resolve({ silent: true }), ms);
    });
    try {
      return await Promise.race([work.then((done) => ({ done })), opened, silent]);
    } finally {
      clearTimeout(timer);
      set.delete(wake);
    }
  }

  protected noDialog(contents: WebContents): void {
    const dialog = this.dialogs.get(contents);
    if (dialog) throw new DialogShown(dialog);
  }

  protected async call<T>(
    contents: WebContents,
    objectId: string,
    fn: string,
    args: unknown[] = [],
    session?: string,
  ): Promise<T> {
    const res = await this.send<EvaluateResult>(
      contents,
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: fn,
        arguments: args.map((a) =>
          typeof a === "object" && a !== null && "objectId" in a ? a : { value: a },
        ),
        returnByValue: true,
      },
      ANSWER_MS,
      session,
    );
    if (res.exceptionDetails) {
      throw new CliError(
        `the page failed: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`,
      );
    }
    return res.result.value as T;
  }

  protected async with<T>(
    tabId: string,
    body: (contents: WebContents, state: TabState) => Promise<T>,
    options: { dialog?: boolean } = {},
  ): Promise<T> {
    const contents = this.contents(tabId);
    if (!options.dialog) this.noDialog(contents);
    const done = this.driven.begin(contents);
    try {
      return await body(contents, this.state(contents));
    } finally {
      done();
      if (contents.debugger.isAttached()) {
        const frames = [...(this.frameSessions.get(contents)?.values() ?? [])];
        await Promise.all(
          [undefined, ...frames].map((session) =>
            this.send(
              contents,
              "Runtime.releaseObjectGroup",
              { objectGroup: OBJECT_GROUP },
              CLEANUP_MS,
              session,
            ).catch(() => {}),
          ),
        );
      }
    }
  }

  protected withDrawn<T>(
    tabId: string,
    body: (contents: WebContents, state: TabState) => Promise<T>,
  ): Promise<T> {
    return this.with(tabId, (contents, state) => this.parked(tabId, () => body(contents, state)));
  }

  private drawnElsewhere(page: BrowserPage): boolean {
    const home = page.host.isDestroyed() ? null : page.host.contentView;
    return BaseWindow.getAllWindows().some(
      (window) =>
        !window.isDestroyed() &&
        window.contentView !== home &&
        window.contentView.children.includes(page.view),
    );
  }

  protected async parked<T>(tabId: string, body: () => Promise<T>): Promise<T> {
    const page = this.pageOf(tabId);
    if (this.mac || !page || page.active) return body();
    const { view } = page;
    if (this.drawnElsewhere(page)) return body();
    const bounds = view.getBounds();
    const host = new BaseWindow({
      show: false,
      width: bounds.width,
      height: bounds.height,
      skipTaskbar: true,
      focusable: false,
    });
    try {
      host.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
      return await body();
    } finally {
      if (host.contentView.children.includes(view)) {
        host.contentView.removeChildView(view);
        view.setBounds(bounds);
      }
      host.destroy();
    }
  }

  protected async capture(tabId: string, contents: WebContents, params: object): Promise<string> {
    let drawing = !this.mac && this.pageOf(tabId)?.active === false;
    const keepDrawing = async () => {
      while (drawing && !contents.isDestroyed()) {
        const image = await contents.capturePage(undefined, { stayHidden: true });
        if (image.isEmpty()) await delay(WAIT_POLL_MS);
      }
    };
    keepDrawing().catch(() => {});
    try {
      const shot = await this.send<{ data: string }>(
        contents,
        "Page.captureScreenshot",
        params,
        DRAW_MS,
      );
      return shot.data;
    } catch (error) {
      if (!(error instanceof PageSilent)) throw error;
      throw new CliError(
        `the page did not draw in ${DRAW_MS / 1000} s; show its tab with "nexus tab show" and try again`,
      );
    } finally {
      drawing = false;
    }
  }

  protected abstract after(
    contents: WebContents,
    text: string,
    before: PageMark,
  ): Promise<ActionResult>;
  protected abstract describePicked(
    tabId: string,
    contents: WebContents,
    state: TabState,
    backendNodeId: number,
    within?: { session?: string; framed?: true },
  ): Promise<PickedElement>;
  protected abstract notPicking(tabId: string): void;
}
