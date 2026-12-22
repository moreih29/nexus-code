import type { WebContents } from "electron";
import { holdPageMenu } from "../../browser/page-menu";
import { CliError } from "../context";
import { CdpDriverLocate } from "./driver-locate";
import {
  type ActionResult,
  ANSWER_MS,
  type BrowserScroll,
  DRAG_INTERCEPT_MS,
  DRAG_START_PX,
  DRAG_STEPS,
  ELEMENT_CLIP,
  type EvaluateResult,
  FOCUS,
  type Located,
  MAX_FULL_HEIGHT,
  OBJECT_GROUP,
  type PageMark,
  SCROLL,
  type Scrolled,
  scrolledText,
  TAKES_TEXT,
  WHEEL_PX,
} from "./driver-support";
import { type KeyPress, parseBrowserKey } from "./keys";
import { DISABLED, PREPARE_FILL } from "./page-scripts";
import type { Box } from "./pick";

export abstract class CdpDriverInput extends CdpDriverLocate {
  click(
    tabId: string,
    target: string,
    options: { double: boolean; force: boolean; right?: boolean },
  ): Promise<ActionResult> {
    this.notPicking(tabId);
    return this.withDrawn(tabId, async (contents, state) => {
      const el = await this.locate(contents, state, target);
      await this.paint(tabId, contents);
      const before = this.mark(contents);
      const verb = options.right ? "Right-clicked" : options.double ? "Double-clicked" : "Clicked";
      const off = await this.call<boolean>(contents, el.objectId, DISABLED, [], el.session);
      const release = holdPageMenu(contents);
      return this.act(
        contents,
        `${verb} ${el.label}${off ? ", which is disabled" : ""}.`,
        before,
        async () => {
          const at = await this.pointerOn(contents, el).catch(async (error: unknown) => {
            const typed =
              error instanceof CliError &&
              (await this.call<boolean>(contents, el.objectId, TAKES_TEXT, [], el.session));
            throw typed
              ? new CliError(`${error.message}; it takes text, so use fill or type --into`)
              : error;
          });
          if (!options.force) await this.checkHit(contents, el, at);
          const button = options.right ? "right" : "left";
          await this.mouseClick(contents, at, options.double ? 2 : 1, el.session, button);
        },
        el,
      ).finally(release);
    });
  }

  protected async mouseClick(
    contents: WebContents,
    at: { x: number; y: number },
    times = 1,
    session?: string,
    button: "left" | "right" = "left",
  ): Promise<void> {
    for (let count = 1; count <= times; count++) {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await this.send(
          contents,
          "Input.dispatchMouseEvent",
          {
            type,
            ...at,
            button,
            buttons: type === "mousePressed" ? (button === "right" ? 2 : 1) : 0,
            clickCount: count,
          },
          ANSWER_MS,
          session,
        );
      }
    }
  }

  protected async focusInFrame(contents: WebContents, el: Located): Promise<void> {
    if (!el.framed) return;
    const typed = await this.call<boolean>(contents, el.objectId, TAKES_TEXT, [], el.session);
    if (!typed) return;
    const at = await this.pointerOn(contents, el).catch(() => null);
    if (at) await this.mouseClick(contents, at, 1, el.session);
    else await this.call(contents, el.objectId, FOCUS, [], el.session);
  }

  hover(tabId: string, target: string, options: { force: boolean }): Promise<ActionResult> {
    this.notPicking(tabId);
    return this.withDrawn(tabId, async (contents, state) => {
      const el = await this.locate(contents, state, target);
      await this.paint(tabId, contents);
      const before = this.mark(contents);
      const at = await this.pointerOn(contents, el);
      if (!options.force) await this.checkHit(contents, el, at);
      return this.after(contents, `Hovered over ${el.label}.`, before);
    });
  }

  drag(tabId: string, from: string, to: string): Promise<ActionResult> {
    this.notPicking(tabId);
    return this.withDrawn(tabId, async (contents, state) => {
      const source = await this.locate(contents, state, from);
      const target = await this.locate(contents, state, to);
      if (source.session !== target.session) {
        throw new CliError(
          `${source.label} and ${target.label} are in frames of different sites; drag within one`,
        );
      }
      const session = source.session;
      await this.paint(tabId, contents);
      const start = await this.pointerOn(contents, source);
      await this.checkHit(contents, source, start);
      const before = this.mark(contents);
      const mouse = (type: string, at: { x: number; y: number }) =>
        this.send(
          contents,
          "Input.dispatchMouseEvent",
          {
            type,
            x: at.x,
            y: at.y,
            button: "left",
            buttons: type === "mouseReleased" ? 0 : 1,
            clickCount: type === "mouseMoved" ? 0 : 1,
          },
          ANSWER_MS,
          session,
        );
      await mouse("mousePressed", start);
      await this.send(contents, "Input.setInterceptDrags", { enabled: true }, ANSWER_MS, session);
      let data: unknown;
      try {
        const intercepted = this.next(contents, "Input.dragIntercepted", DRAG_INTERCEPT_MS);
        await mouse("mouseMoved", { x: start.x + DRAG_START_PX, y: start.y + DRAG_START_PX });
        data = ((await intercepted) as { data?: unknown } | null)?.data;
      } finally {
        await this.send(
          contents,
          "Input.setInterceptDrags",
          { enabled: false },
          ANSWER_MS,
          session,
        ).catch(() => {});
      }
      const end = await this.point(contents, target);
      if (data !== undefined) {
        for (const type of ["dragEnter", "dragOver", "drop"]) {
          await this.send(
            contents,
            "Input.dispatchDragEvent",
            { type, x: end.x, y: end.y, data, modifiers: 0 },
            ANSWER_MS,
            session,
          );
        }
      } else {
        for (let step = 1; step <= DRAG_STEPS; step++) {
          await mouse("mouseMoved", {
            x: start.x + ((end.x - start.x) * step) / DRAG_STEPS,
            y: start.y + ((end.y - start.y) * step) / DRAG_STEPS,
          });
        }
        await mouse("mouseReleased", end);
      }
      return this.after(contents, `Dragged ${source.label} onto ${target.label}.`, before);
    });
  }

  scroll(tabId: string, scroll: BrowserScroll, within?: string): Promise<ActionResult> {
    this.notPicking(tabId);
    return this.with(tabId, async (contents, state) => {
      const before = this.mark(contents);
      if (scroll.kind === "to") {
        const el = await this.locate(contents, state, scroll.target);
        await this.send(
          contents,
          "DOM.scrollIntoViewIfNeeded",
          { backendNodeId: el.backendNodeId },
          ANSWER_MS,
          el.session,
        );
        return this.after(contents, `Scrolled ${el.label} into view.`, before);
      }
      if (scroll.kind === "by" && scroll.wheel) {
        const el = within === undefined ? null : await this.locate(contents, state, within);
        if (el) await this.paint(tabId, contents);
        return this.wheel(contents, scroll, el, before);
      }
      const box: Pick<Located, "objectId" | "label" | "session"> =
        within === undefined
          ? { objectId: await this.documentObject(contents), label: "the page" }
          : await this.locate(contents, state, within);
      const how = scroll.kind === "end" ? { end: scroll.end } : scroll;
      const done = await this.call<Scrolled>(contents, box.objectId, SCROLL, [how], box.session);
      return this.after(contents, scrolledText(box.label, scroll, done), before);
    });
  }

  protected async wheel(
    contents: WebContents,
    scroll: Extract<BrowserScroll, { kind: "by" }>,
    el: Located | null,
    before: PageMark,
  ): Promise<ActionResult> {
    const { way, amount = WHEEL_PX } = scroll;
    const across = way === "left" || way === "right";
    const by = way === "up" || way === "left" ? -amount : amount;
    const over = el ? ` over ${el.label}` : "";
    return this.act(
      contents,
      `Turned the mouse wheel ${way} ${amount}px${over}.`,
      before,
      async () => {
        const at = el ? await this.pointerOn(contents, el) : await this.middle(contents);
        await this.send(
          contents,
          "Input.dispatchMouseEvent",
          { type: "mouseWheel", ...at, deltaX: across ? by : 0, deltaY: across ? 0 : by },
          ANSWER_MS,
          el?.session,
        );
      },
      el ?? undefined,
    );
  }

  protected async middle(contents: WebContents): Promise<{ x: number; y: number }> {
    const { cssVisualViewport: view } = await this.send<{
      cssVisualViewport: { clientWidth: number; clientHeight: number };
    }>(contents, "Page.getLayoutMetrics");
    return { x: Math.round(view.clientWidth / 2), y: Math.round(view.clientHeight / 2) };
  }

  protected async pointerOn(contents: WebContents, el: Located): Promise<{ x: number; y: number }> {
    let at = await this.point(contents, el);
    for (let tries = 0; tries < 3; tries++) {
      await this.send(
        contents,
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", ...at, button: "none" },
        ANSWER_MS,
        el.session,
      );
      const now = await this.point(contents, el);
      if (Math.abs(now.x - at.x) < 1 && Math.abs(now.y - at.y) < 1) return now;
      at = now;
    }
    return at;
  }

  protected async framedBox(contents: WebContents, el: Located): Promise<Box | null> {
    const { quads } = await this.send<{ quads: number[][] }>(
      contents,
      "DOM.getContentQuads",
      { backendNodeId: el.backendNodeId },
      ANSWER_MS,
      el.session,
    ).catch(() => ({ quads: [] as number[][] }));
    const quad = quads[0];
    if (!quad) return null;
    const offset = await this.frameOffset(contents, el.session);
    const { cssLayoutViewport } = await this.send<{
      cssLayoutViewport: { pageX: number; pageY: number };
    }>(contents, "Page.getLayoutMetrics");
    const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
    const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
    const width = Math.max(...xs) - Math.min(...xs);
    const height = Math.max(...ys) - Math.min(...ys);
    if (width < 1 || height < 1) return null;
    return {
      x: Math.min(...xs) + offset.x + cssLayoutViewport.pageX,
      y: Math.min(...ys) + offset.y + cssLayoutViewport.pageY,
      width,
      height,
    };
  }

  protected async documentObject(contents: WebContents): Promise<string> {
    const res = await this.send<EvaluateResult>(contents, "Runtime.evaluate", {
      expression: "document",
      objectGroup: OBJECT_GROUP,
    });
    const objectId = res.result.objectId;
    if (!objectId) throw new CliError("the page has no document");
    return objectId;
  }

  protected next(contents: WebContents, method: string, ms: number): Promise<unknown> {
    const debug = contents.debugger;
    return new Promise((resolve) => {
      const onMessage = (_event: unknown, name: string, params: unknown) => {
        if (name !== method) return;
        clearTimeout(timer);
        debug.removeListener("message", onMessage);
        resolve(params);
      };
      const timer = setTimeout(() => {
        debug.removeListener("message", onMessage);
        resolve(null);
      }, ms);
      debug.on("message", onMessage);
    });
  }

  fill(tabId: string, target: string, text: string): Promise<ActionResult> {
    this.notPicking(tabId);
    return this.with(tabId, async (contents, state) => {
      const el = await this.locate(contents, state, target);
      await this.send(
        contents,
        "DOM.scrollIntoViewIfNeeded",
        { backendNodeId: el.backendNodeId },
        ANSWER_MS,
        el.session,
      ).catch(() => {});
      await this.focusInFrame(contents, el);
      const before = this.mark(contents);
      const ready = await this.call<{
        kind?: "set" | "text" | "keys";
        value?: string;
        error?: string;
      }>(contents, el.objectId, PREPARE_FILL, [text], el.session);
      if (ready.error) throw new CliError(`cannot fill ${el.label}: ${ready.error}`);
      if (ready.kind === "keys") {
        await this.pressKey(contents, parseBrowserKey(this.mac ? "cmd-a" : "ctrl-a", this.mac));
      }
      if (ready.kind === "text" || ready.kind === "keys") {
        if (text === "") await this.pressKey(contents, parseBrowserKey("Delete", this.mac));
        else await this.send(contents, "Input.insertText", { text });
      }
      const shown = ready.kind === "set" ? (ready.value ?? text) : text;
      return this.after(contents, `Filled ${el.label} with ${JSON.stringify(shown)}.`, before);
    });
  }

  type(tabId: string, text: string, target?: string): Promise<ActionResult> {
    this.notPicking(tabId);
    return this.with(tabId, async (contents, state) => {
      let into = "";
      if (target !== undefined) {
        const el = await this.locate(contents, state, target);
        await this.focusInFrame(contents, el);
        await this.send(
          contents,
          "DOM.focus",
          { backendNodeId: el.backendNodeId },
          ANSWER_MS,
          el.session,
        ).catch(() => {
          throw new CliError(`${el.label} cannot take focus`);
        });
        into = ` into ${el.label}`;
      }
      const before = this.mark(contents);
      await this.send(contents, "Input.insertText", { text });
      return this.after(contents, `Typed ${JSON.stringify(text)}${into}.`, before);
    });
  }

  press(tabId: string, keys: readonly string[]): Promise<ActionResult> {
    const presses = keys.map((k) => parseBrowserKey(k, this.mac));
    this.notPicking(tabId);
    return this.with(tabId, async (contents) => {
      const before = this.mark(contents);
      return this.act(contents, `Pressed ${keys.join(" ")}.`, before, async () => {
        for (const press of presses) await this.pressKey(contents, press);
      });
    });
  }

  protected async pressKey(contents: WebContents, press: KeyPress): Promise<void> {
    const common = {
      key: press.key,
      code: press.code,
      windowsVirtualKeyCode: press.keyCode,
      nativeVirtualKeyCode: press.keyCode,
      modifiers: press.modifiers,
    };
    await this.send(contents, "Input.dispatchKeyEvent", {
      ...common,
      type: press.text === undefined ? "rawKeyDown" : "keyDown",
      ...(press.text === undefined ? {} : { text: press.text, unmodifiedText: press.text }),
      ...(press.commands ? { commands: press.commands } : {}),
    });
    await this.send(contents, "Input.dispatchKeyEvent", { ...common, type: "keyUp" });
  }

  screenshot(tabId: string, options: { full: boolean; element?: string }): Promise<string> {
    return this.withDrawn(tabId, async (contents, state) => {
      if (options.element !== undefined) {
        const el = await this.locate(contents, state, options.element);
        await this.send(
          contents,
          "DOM.scrollIntoViewIfNeeded",
          { backendNodeId: el.backendNodeId },
          ANSWER_MS,
          el.session,
        ).catch(() => {});
        const box = el.framed
          ? await this.framedBox(contents, el)
          : await this.call<Box | null>(contents, el.objectId, ELEMENT_CLIP);
        if (box === null) throw new CliError(`${el.label} is not visible on the page`);
        const clip = {
          ...box,
          height: Math.min(box.height, MAX_FULL_HEIGHT),
          scale: 1,
        };
        return this.capture(tabId, contents, { format: "png", captureBeyondViewport: true, clip });
      }
      if (!options.full) return this.capture(tabId, contents, { format: "png" });
      const metrics = await this.send<{
        cssContentSize?: { width: number; height: number };
        contentSize: { width: number; height: number };
      }>(contents, "Page.getLayoutMetrics");
      const size = metrics.cssContentSize ?? metrics.contentSize;
      const clip = {
        x: 0,
        y: 0,
        width: Math.ceil(size.width),
        height: Math.min(Math.ceil(size.height), MAX_FULL_HEIGHT),
        scale: 1,
      };
      return this.capture(tabId, contents, { format: "png", captureBeyondViewport: true, clip });
    });
  }
}
