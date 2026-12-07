import type { WebContents } from "electron";
import { CliError } from "../context";
import { CdpDriverLocate } from "./driver-locate";
import {
  type ActionResult,
  type BrowserScroll,
  DRAG_INTERCEPT_MS,
  DRAG_START_PX,
  DRAG_STEPS,
  ELEMENT_CLIP,
  type EvaluateResult,
  type Located,
  MAX_FULL_HEIGHT,
  OBJECT_GROUP,
  PREPARE_FILL,
  SCROLL,
  type Scrolled,
  scrolledText,
} from "./driver-support";
import { type KeyPress, parseBrowserKey } from "./keys";
import type { Box } from "./pick";

export abstract class CdpDriverInput extends CdpDriverLocate {
  click(
    tabId: string,
    target: string,
    options: { double: boolean; force: boolean },
  ): Promise<ActionResult> {
    this.notPicking(tabId);
    return this.withDrawn(tabId, async (contents, state) => {
      const el = await this.locate(contents, state, target);
      await this.paint(tabId, contents);
      const before = this.mark(contents);
      const what = `${options.double ? "Double-clicked" : "Clicked"} ${el.label}.`;
      return this.act(contents, what, before, async () => {
        const at = await this.pointerOn(contents, el);
        if (!options.force) await this.checkHit(contents, el, at);
        for (let count = 1; count <= (options.double ? 2 : 1); count++) {
          for (const type of ["mousePressed", "mouseReleased"]) {
            await this.send(contents, "Input.dispatchMouseEvent", {
              type,
              ...at,
              button: "left",
              buttons: type === "mousePressed" ? 1 : 0,
              clickCount: count,
            });
          }
        }
      });
    });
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
      await this.paint(tabId, contents);
      const start = await this.pointerOn(contents, source);
      await this.checkHit(contents, source, start);
      const before = this.mark(contents);
      const mouse = (type: string, at: { x: number; y: number }) =>
        this.send(contents, "Input.dispatchMouseEvent", {
          type,
          x: at.x,
          y: at.y,
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          clickCount: type === "mouseMoved" ? 0 : 1,
        });
      await mouse("mousePressed", start);
      await this.send(contents, "Input.setInterceptDrags", { enabled: true });
      let data: unknown;
      try {
        const intercepted = this.next(contents, "Input.dragIntercepted", DRAG_INTERCEPT_MS);
        await mouse("mouseMoved", { x: start.x + DRAG_START_PX, y: start.y + DRAG_START_PX });
        data = ((await intercepted) as { data?: unknown } | null)?.data;
      } finally {
        await this.send(contents, "Input.setInterceptDrags", { enabled: false }).catch(() => {});
      }
      const target = await this.locate(contents, state, to);
      const end = await this.point(contents, target);
      if (data !== undefined) {
        for (const type of ["dragEnter", "dragOver", "drop"]) {
          await this.send(contents, "Input.dispatchDragEvent", {
            type,
            x: end.x,
            y: end.y,
            data,
            modifiers: 0,
          });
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
        await this.send(contents, "DOM.scrollIntoViewIfNeeded", {
          backendNodeId: el.backendNodeId,
        });
        return this.after(contents, `Scrolled ${el.label} into view.`, before);
      }
      const box =
        within === undefined
          ? { objectId: await this.documentObject(contents), label: "the page" }
          : await this.locate(contents, state, within);
      const how = scroll.kind === "end" ? { end: scroll.end } : scroll;
      const done = await this.call<Scrolled>(contents, box.objectId, SCROLL, [how]);
      return this.after(contents, scrolledText(box.label, scroll, done), before);
    });
  }

  protected async pointerOn(contents: WebContents, el: Located): Promise<{ x: number; y: number }> {
    let at = await this.point(contents, el);
    for (let tries = 0; tries < 3; tries++) {
      await this.send(contents, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...at,
        button: "none",
      });
      const now = await this.point(contents, el);
      if (Math.abs(now.x - at.x) < 1 && Math.abs(now.y - at.y) < 1) return now;
      at = now;
    }
    return at;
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
      await this.send(contents, "DOM.scrollIntoViewIfNeeded", {
        backendNodeId: el.backendNodeId,
      }).catch(() => {});
      const before = this.mark(contents);
      const ready = await this.call<{ kind?: "set" | "text"; value?: string; error?: string }>(
        contents,
        el.objectId,
        PREPARE_FILL,
        [text],
      );
      if (ready.error) throw new CliError(`cannot fill ${el.label}: ${ready.error}`);
      if (ready.kind === "text") {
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
        await this.send(contents, "DOM.focus", { backendNodeId: el.backendNodeId }).catch(() => {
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
        await this.send(contents, "DOM.scrollIntoViewIfNeeded", {
          backendNodeId: el.backendNodeId,
        }).catch(() => {});
        const box = await this.call<Box | null>(contents, el.objectId, ELEMENT_CLIP);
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
