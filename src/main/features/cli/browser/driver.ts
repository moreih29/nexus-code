import { BaseWindow, type Input, screen, type WebContents } from "electron";
import { CliError } from "../context";
import { DESCRIBE_COMPONENT, type PickedComponent } from "./component";
import { CdpDriverPage } from "./driver-page";
import {
  ANSWER_MS,
  type BrowserDriver,
  delay,
  endInspect,
  LOAD_MS,
  OBJECT_GROUP,
  once,
  PICK_HIGHLIGHT,
  PickControl,
  type RemoteObject,
  remember,
  SHOW_MS,
  type TabState,
  WAIT_POLL_MS,
} from "./driver-support";
import {
  cleanPicked,
  DESCRIBE_PICKED,
  type PickCancel,
  type PickedDetails,
  type PickedElement,
  type PickResult,
} from "./pick";
import { type AxNode, roleAndName } from "./snapshot";

export type {
  ActionResult,
  BrowserDriver,
  BrowserPage,
  BrowserScroll,
  BrowserViewState,
  BrowserWaitCondition,
  PageDialog,
  PageDownload,
  PageInfo,
  PageSnapshot,
  RequestDetails,
  ResponseBody,
} from "./driver-support";

export class CdpBrowserDriver extends CdpDriverPage implements BrowserDriver {
  cancelPick(tabId: string): void {
    this.picking.get(tabId)?.end("aborted");
  }

  pick(tabId: string, options: { timeoutMs: number; signal?: AbortSignal }): Promise<PickResult> {
    const control = new PickControl();
    this.picking.get(tabId)?.end("replaced");
    this.picking.set(tabId, control);
    const timer = setTimeout(() => control.end("timeout"), options.timeoutMs);
    const onAbort = () => control.end("aborted");
    options.signal?.addEventListener("abort", onAbort);
    if (options.signal?.aborted) control.end("aborted");
    return this.with(tabId, async (contents, state) => {
      const unwatch = this.watchPick(contents, control);
      try {
        const ready = this.pickable(tabId, contents, control);
        ready.catch(() => {});
        await Promise.race([ready, control.ended]);
        if (control.reason !== null) return { cancelled: control.reason };
        const outcome = await this.inspectMode(tabId, contents, control);
        if ("cancelled" in outcome) return outcome;
        return { picked: await this.describePicked(tabId, contents, state, outcome.backendNodeId) };
      } finally {
        unwatch();
      }
    }).finally(() => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (this.picking.get(tabId) !== control) return;
      this.picking.delete(tabId);
      const page = this.pageOf(tabId);
      if (page) endInspect(page.contents);
    });
  }

  protected notPicking(tabId: string): void {
    if (this.picking.has(tabId)) {
      throw new CliError(
        "the user is picking an element in this browser tab; try again once the pick ends",
      );
    }
  }

  protected async pickable(
    tabId: string,
    contents: WebContents,
    control: PickControl,
  ): Promise<void> {
    const deadline = Date.now() + SHOW_MS;
    while (!this.pageOf(tabId)?.active) {
      if (control.reason !== null) return;
      if (Date.now() >= deadline) {
        throw new CliError('the browser tab is not shown; show it with "nexus tab show"');
      }
      await delay(WAIT_POLL_MS);
    }
    if (contents.isLoading()) await once(contents, "did-stop-loading", LOAD_MS);
  }

  protected watchPick(contents: WebContents, control: PickControl): () => void {
    const debug = contents.debugger;
    const onInput = (event: { preventDefault(): void }, input: Input) => {
      if (input.type === "keyDown" && input.key === "Escape") {
        event.preventDefault();
        control.end("escape");
      }
    };
    const onMessage = (_event: unknown, method: string) => {
      if (method === "Overlay.inspectModeCanceled") control.end("escape");
    };
    const onNavigate = () => control.end("navigated");
    const onClosed = () => control.end("closed");
    contents.on("before-input-event", onInput);
    contents.on("did-navigate", onNavigate);
    contents.once("destroyed", onClosed);
    debug.on("message", onMessage);
    debug.on("detach", onClosed);
    return () => {
      contents.removeListener("before-input-event", onInput);
      contents.removeListener("did-navigate", onNavigate);
      contents.removeListener("destroyed", onClosed);
      debug.removeListener("message", onMessage);
      debug.removeListener("detach", onClosed);
    };
  }

  protected async inspectMode(
    tabId: string,
    contents: WebContents,
    control: PickControl,
  ): Promise<{ backendNodeId: number } | { cancelled: PickCancel }> {
    await this.send(contents, "DOM.enable");
    await this.send(contents, "Overlay.enable");
    if (control.reason !== null) return { cancelled: control.reason };
    const debug = contents.debugger;
    return new Promise((resolve, reject) => {
      let done = false;
      const stop = (): boolean => {
        if (done) return false;
        done = true;
        clearInterval(watch);
        debug.removeListener("message", onMessage);
        if (this.picking.get(tabId) === control) endInspect(contents);
        return true;
      };
      const onMessage = (_event: unknown, method: string, params: { backendNodeId?: number }) => {
        if (method === "Overlay.inspectNodeRequested" && params.backendNodeId !== undefined) {
          if (stop()) resolve({ backendNodeId: params.backendNodeId });
        }
      };
      const watch = setInterval(() => {
        if (!this.pageOf(tabId)?.active) control.end("hidden");
      }, WAIT_POLL_MS);
      debug.on("message", onMessage);
      void control.ended.then((reason) => {
        if (stop()) resolve({ cancelled: reason });
      });
      this.send(contents, "Overlay.setInspectMode", {
        mode: "searchForNode",
        highlightConfig: PICK_HIGHLIGHT,
      }).then(
        () => {
          if (done) return;
          contents.focus();
          this.hoverAtCursor(tabId, contents);
        },
        (error: unknown) => {
          if (stop()) reject(error);
        },
      );
    });
  }

  protected hoverAtCursor(tabId: string, contents: WebContents): void {
    const page = this.pageOf(tabId);
    if (!page) return;
    const win = BaseWindow.getAllWindows().find((w) => w.contentView.children.includes(page.view));
    if (!win) return;
    const cursor = screen.getCursorScreenPoint();
    const content = win.getContentBounds();
    const bounds = page.view.getBounds();
    const x = cursor.x - content.x - bounds.x;
    const y = cursor.y - content.y - bounds.y;
    if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return;
    this.send(contents, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y }).catch(() => {});
  }

  protected async describePicked(
    tabId: string,
    contents: WebContents,
    state: TabState,
    backendNodeId: number,
    within: { session?: string; framed?: true } = {},
  ): Promise<PickedElement> {
    const { session, framed } = within;
    const { object } = await this.send<{ object: RemoteObject }>(
      contents,
      "DOM.resolveNode",
      { backendNodeId, objectGroup: OBJECT_GROUP },
      ANSWER_MS,
      session,
    );
    if (!object.objectId) throw new CliError("the picked element is gone from the page");
    const details = await this.call<PickedDetails>(
      contents,
      object.objectId,
      DESCRIBE_PICKED,
      [],
      session,
    );
    const component = await this.call<PickedComponent | null>(
      contents,
      object.objectId,
      DESCRIBE_COMPONENT,
      [],
      session,
    ).catch(() => null);
    let role = "";
    let name = "";
    try {
      const { nodes } = await this.send<{ nodes: AxNode[] }>(
        contents,
        "Accessibility.getPartialAXTree",
        { backendNodeId, fetchRelatives: false },
        ANSWER_MS,
        session,
      );
      const node = nodes.find((n) => n.backendDOMNodeId === backendNodeId) ?? nodes[0];
      if (node) ({ role, name } = roleAndName(node));
    } catch {}
    const ref = remember(state, {
      backendNodeId,
      role,
      name,
      ...(session === undefined ? {} : { session }),
      ...(framed ? { framed } : {}),
    });
    const png =
      details.clip === null || framed
        ? undefined
        : await this.capture(tabId, contents, {
            format: "png",
            clip: { ...details.clip, scale: 1 },
          }).catch(() => undefined);
    return cleanPicked({
      url: contents.getURL(),
      title: contents.getTitle(),
      role,
      name,
      ref,
      ...details,
      ...(png === undefined ? {} : { png }),
      ...(component ? { component } : {}),
    });
  }
}
