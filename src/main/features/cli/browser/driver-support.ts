import type { Rectangle, View, WebContents } from "electron";
import type { BrowserHostWindow } from "../../browser/registry-support";
import { CliError } from "../context";
import type { ConsoleEntry } from "./console-log";
import { dialogText, type PageDialog } from "./dialog";
import type { NetworkEntry } from "./network-log";
import type { PickCancel, PickedElement, PickResult } from "./pick";
import type { SnapshotRef } from "./snapshot";

export interface PageInfo {
  readonly url: string;
  readonly title: string;
  readonly unsettled?: string;
  readonly download?: PageDownload;
}

export interface PageDownload {
  readonly url: string;
  readonly file: string;
  readonly type: string;
}

export interface PageSnapshot extends PageInfo {
  readonly text: string;
  readonly omitted: number;
}

export interface SnapshotRequest {
  readonly maxLines: number;
  readonly within?: string;
  readonly find?: string;
}

export interface ElementText {
  readonly label: string;
  readonly text: string;
}

export interface PageText extends PageInfo {
  readonly texts: readonly ElementText[];
}

export type { PageDialog } from "./dialog";

export interface RequestDetails {
  readonly entry: NetworkEntry;
  readonly postData?: string;
  readonly body: ResponseBody;
}

export type ResponseBody =
  | { readonly kind: "text"; readonly text: string; readonly length: number }
  | { readonly kind: "binary"; readonly bytes: number }
  | { readonly kind: "none"; readonly why: string };

export interface ActionResult extends PageInfo {
  readonly text: string;
  readonly navigated: boolean;
}

export interface PageMark {
  readonly url: string;
  readonly navigations: number;
}

export type BrowserScroll =
  | {
      readonly kind: "by";
      readonly way: "up" | "down" | "left" | "right";
      readonly amount?: number;
    }
  | { readonly kind: "end"; readonly end: "top" | "bottom" }
  | { readonly kind: "to"; readonly target: string };

export type BrowserWaitCondition =
  | { readonly kind: "load" }
  | { readonly kind: "text"; readonly text: string; readonly gone: boolean }
  | { readonly kind: "selector"; readonly selector: string; readonly gone: boolean }
  | { readonly kind: "url"; readonly pattern: RegExp };

export interface BrowserPage {
  readonly contents: WebContents;
  readonly view: View;
  readonly host: BrowserHostWindow;
  readonly active: boolean;
  readonly loadFailure?: { url: string; description: string } | null;
}

export interface BrowserViewState {
  readonly visible: boolean;
  readonly bounds: Rectangle | null;
}

export interface BrowserDriver {
  viewState(tabId: string): BrowserViewState;
  snapshot(tabId: string, options: SnapshotRequest): Promise<PageSnapshot>;
  text(tabId: string, target?: string): Promise<PageText>;
  click(
    tabId: string,
    target: string,
    options: { double: boolean; force: boolean },
  ): Promise<ActionResult>;
  hover(tabId: string, target: string, options: { force: boolean }): Promise<ActionResult>;
  drag(tabId: string, from: string, to: string): Promise<ActionResult>;
  scroll(tabId: string, scroll: BrowserScroll, within?: string): Promise<ActionResult>;
  fill(tabId: string, target: string, text: string): Promise<ActionResult>;
  type(tabId: string, text: string, target?: string): Promise<ActionResult>;
  press(tabId: string, keys: readonly string[]): Promise<ActionResult>;
  upload(tabId: string, target: string, files: readonly string[]): Promise<ActionResult>;
  dialog(tabId: string): Promise<PageDialog | null>;
  answerDialog(tabId: string, accept: boolean): Promise<ActionResult>;
  screenshot(tabId: string, options: { full: boolean; element?: string }): Promise<string>;
  inspect(tabId: string, target: string): Promise<PickedElement>;
  evaluate(tabId: string, expression: string): Promise<unknown>;
  console(tabId: string, clear: boolean): readonly ConsoleEntry[];
  network(tabId: string, clear: boolean): readonly NetworkEntry[];
  request(tabId: string, id: number, maxBody: number): Promise<RequestDetails>;
  waitFor(tabId: string, condition: BrowserWaitCondition, timeoutMs: number): Promise<boolean>;
  settle(tabId: string): Promise<PageInfo | null>;
  pick(tabId: string, options: { timeoutMs: number; signal?: AbortSignal }): Promise<PickResult>;
}

export const OBJECT_GROUP = "nexus-cli";
export const NAVIGATION_START_MS = 300;
export const LOAD_MS = 15_000;
export const EVALUATE_MS = 60_000;
export const DRAW_MS = 30_000;
export const WAIT_POLL_MS = 250;
export const PAGE_START_MS = 3_000;
export const DOWNLOAD_START_MS = 1_000;
export const DOWNLOAD_POLL_MS = 50;
export const HIDDEN_SIZE = { width: 1280, height: 800 };
export const MAX_FULL_HEIGHT = 16_384;
export const SHOW_MS = 3_000;
export const PICK_HIGHLIGHT = {
  showInfo: true,
  showAccessibilityInfo: true,
  contentColor: { r: 111, g: 168, b: 220, a: 0.66 },
  paddingColor: { r: 147, g: 196, b: 125, a: 0.55 },
  borderColor: { r: 255, g: 229, b: 153, a: 0.66 },
  marginColor: { r: 246, g: 178, b: 107, a: 0.66 },
};

export interface TabState {
  refs: ReadonlyMap<string, SnapshotRef>;
  loads: number;
  snapshotLoads: number;
}

export interface Located {
  readonly objectId: string;
  readonly backendNodeId: number;
  readonly label: string;
  readonly session?: string;
  readonly framed?: true;
}

export const MAX_ELEMENTS = 20;
export const WATCH_MS = 1_000;
export const WATCH_POLL_MS = 100;
export const UNCHANGED = `Nothing on the page changed within ${WATCH_MS / 1000} s.`;

export const TAKES_TEXT = `function () {
  if (this instanceof HTMLTextAreaElement) return !this.disabled && !this.readOnly;
  if (this instanceof HTMLInputElement) {
    const fixed = ["checkbox", "radio", "button", "submit", "reset", "image", "file", "hidden"];
    return !fixed.includes(this.type.toLowerCase()) && !this.disabled && !this.readOnly;
  }
  return !!this.isContentEditable;
}`;

export const TEXT_OF = `function () {
  const el = this;
  if (el.nodeType === 9) return (el.body || el.documentElement).innerText;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  if (el instanceof HTMLSelectElement) return [...el.selectedOptions].map((o) => o.label).join(", ");
  if (el instanceof HTMLIFrameElement || el instanceof HTMLFrameElement) {
    try {
      const doc = el.contentDocument;
      return doc ? (doc.body || doc.documentElement).innerText : "";
    } catch {
      return "";
    }
  }
  return typeof el.innerText === "string" ? el.innerText : el.textContent || "";
}`;

export const WATCH_START = `function () {
  const doc = this.nodeType === 9 ? this : this.ownerDocument;
  const win = doc.defaultView;
  const el = this.nodeType === 1 ? this : null;
  const focus = doc.activeElement;
  const watch = {
    count: 0,
    doc,
    el,
    focus,
    focusValue: focus ? focus.value : undefined,
    checked: el ? el.checked : undefined,
    value: el ? el.value : undefined,
    x: win ? win.scrollX : 0,
    y: win ? win.scrollY : 0,
  };
  watch.observer = new MutationObserver((records) => {
    watch.count += records.length;
  });
  watch.observer.observe(doc, { subtree: true, childList: true, attributes: true, characterData: true });
  return watch;
}`;

export const WATCH_CHANGED = `function (last) {
  const w = this;
  w.count += w.observer.takeRecords().length;
  if (last) w.observer.disconnect();
  const win = w.doc.defaultView;
  const focus = w.doc.activeElement;
  if (focus && (focus.tagName === "IFRAME" || focus.tagName === "FRAME")) return null;
  const editable =
    !!focus &&
    (focus.isContentEditable ||
      focus.tagName === "TEXTAREA" ||
      focus.tagName === "SELECT" ||
      (focus.tagName === "INPUT" &&
        !/^(button|submit|reset|checkbox|radio|image|file|color|range|hidden)$/i.test(focus.type)));
  const onClicked = !!w.el && !!focus && (w.el.contains(focus) || focus.contains(w.el));
  return (
    w.count > 0 ||
    (focus !== w.focus && (editable || !onClicked)) ||
    (!!focus && focus === w.focus && focus.value !== w.focusValue) ||
    (!!w.el && (w.el.checked !== w.checked || w.el.value !== w.value)) ||
    (!!win && (win.scrollX !== w.x || win.scrollY !== w.y))
  );
}`;

export interface RemoteObject {
  readonly type: string;
  readonly subtype?: string;
  readonly value?: unknown;
  readonly unserializableValue?: string;
  readonly objectId?: string;
  readonly description?: string;
}

export interface EvaluateResult {
  readonly result: RemoteObject;
  readonly exceptionDetails?: { readonly text: string; readonly exception?: RemoteObject };
}

export const PREPARE_FILL = `function (text) {
  const el = this;
  if (el instanceof HTMLSelectElement) {
    const options = [...el.options];
    const wanted = text.trim().toLowerCase();
    const pick =
      options.find((o) => o.value === text) ||
      options.find((o) => o.label === text) ||
      options.find((o) => o.label.trim().toLowerCase() === wanted);
    if (!pick) return { error: "it has no option " + JSON.stringify(text) + "; it has " + options.map((o) => JSON.stringify(o.label)).join(", ") };
    el.value = pick.value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { kind: "set", value: pick.label };
  }
  if (el instanceof HTMLInputElement) {
    const type = el.type.toLowerCase();
    if (["checkbox", "radio", "button", "submit", "reset", "image", "file", "hidden"].includes(type)) {
      return { error: "a " + type + " input takes no text; use nexus browser click" };
    }
    if (el.disabled || el.readOnly) return { error: "it is disabled or read-only" };
    if (["date", "time", "datetime-local", "month", "week", "color", "range"].includes(type)) {
      el.focus();
      el.value = text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { kind: "set", value: el.value };
    }
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (el.disabled || el.readOnly) return { error: "it is disabled or read-only" };
    el.focus();
    el.select();
    return { kind: "text" };
  }
  if (el.isContentEditable) {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { kind: "text" };
  }
  return { error: "it is not a text field, a select or an editable element" };
}`;

export const CONTAINS = `function (hit) {
  for (let node = hit; node; node = node.parentNode || node.host) if (node === this) return true;
  return false;
}`;

export const DESCRIBE = `function () {
  if (this.nodeType !== 1) return this.nodeName.toLowerCase();
  const id = this.id ? "#" + this.id : "";
  const cls = typeof this.className === "string" && this.className.trim()
    ? "." + this.className.trim().split(/\\s+/).slice(0, 3).join(".")
    : "";
  return "<" + this.localName + id + cls + ">";
}`;

export const FILE_INPUT = `function () {
  return { file: this instanceof HTMLInputElement && this.type === "file", multiple: !!this.multiple };
}`;

export const CLEAR_FILES = `function () {
  if (this.files.length === 0) return;
  this.value = "";
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
}`;

export const ELEMENT_CLIP = `function () {
  const r = this.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };
}`;

export const SCROLL = `function (how) {
  const page = this.nodeType === 9;
  const box = page ? document.scrollingElement || document.documentElement : this;
  const view = { w: page ? innerWidth : box.clientWidth, h: page ? innerHeight : box.clientHeight };
  const before = { x: box.scrollLeft, y: box.scrollTop };
  if (how.end === "top") box.scrollTo({ top: 0, behavior: "instant" });
  else if (how.end === "bottom") box.scrollTo({ top: box.scrollHeight, behavior: "instant" });
  else {
    const across = how.way === "left" || how.way === "right";
    const step = how.amount ?? Math.round((across ? view.w : view.h) * 0.8);
    const sign = how.way === "up" || how.way === "left" ? -1 : 1;
    box.scrollBy({ left: across ? sign * step : 0, top: across ? 0 : sign * step, behavior: "instant" });
  }
  return {
    moved: { x: box.scrollLeft - before.x, y: box.scrollTop - before.y },
    at: { x: box.scrollLeft, y: box.scrollTop },
    max: { x: box.scrollWidth - box.clientWidth, y: box.scrollHeight - box.clientHeight },
  };
}`;

export interface Scrolled {
  readonly moved: { readonly x: number; readonly y: number };
  readonly at: { readonly x: number; readonly y: number };
  readonly max: { readonly x: number; readonly y: number };
}

export const NETWORK_BUFFERS = { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000 };

export function looksLikeText(bytes: Buffer): boolean {
  const head = bytes.length > 4096 ? bytes.subarray(0, 4093) : bytes;
  if (head.includes(0)) return false;
  return !head.toString("utf8").includes("\uFFFD");
}

export const ATTACH_ANSWER_MS = 2_000;
export const ANSWER_MS = 30_000;
export const CLEANUP_MS = 1_000;

export const DRAG_START_PX = 8;
export const DRAG_INTERCEPT_MS = 250;
export const DRAG_STEPS = 5;

export function label(ref: SnapshotRef, name: string): string {
  return `${ref.role}${ref.name === "" ? "" : ` ${JSON.stringify(ref.name)}`} (${name})`;
}

export function once(
  contents: WebContents,
  event: "did-start-loading" | "did-stop-loading",
  ms: number,
): Promise<boolean> {
  const emitter: NodeJS.EventEmitter = contents;
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      emitter.removeListener(event, done);
      resolve(false);
    }, ms);
    emitter.once(event, done);
  });
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class DialogShown extends CliError {
  constructor(dialog: PageDialog) {
    super(dialogText(dialog));
  }
}

export class PageSilent extends CliError {
  constructor(ms: number) {
    super(
      `the page did not answer in ${ms / 1000} s; it may be stuck in a script: close its tab and open the page again`,
    );
  }
}

export function unsettledText(dialog: PageDialog | undefined, loading: boolean): string | null {
  if (dialog) return dialogText(dialog);
  if (loading) return `The page was still loading after ${LOAD_MS / 1000} s.`;
  return null;
}

export class PickControl {
  reason: PickCancel | null = null;
  readonly ended: Promise<PickCancel>;
  private settle: (reason: PickCancel) => void = () => {};

  constructor() {
    this.ended = new Promise((resolve) => {
      this.settle = resolve;
    });
  }

  readonly end = (reason: PickCancel): void => {
    if (this.reason !== null) return;
    this.reason = reason;
    this.settle(reason);
  };
}

export function endInspect(contents: WebContents): void {
  const debug = contents.debugger;
  if (contents.isDestroyed() || !debug.isAttached()) return;
  debug
    .sendCommand("Overlay.setInspectMode", { mode: "none", highlightConfig: {} })
    .catch(() => {});
  debug.sendCommand("Overlay.hideHighlight").catch(() => {});
}

export function remember(state: TabState, element: SnapshotRef): string {
  if (state.loads !== state.snapshotLoads) {
    state.refs = new Map();
    state.snapshotLoads = state.loads;
  }
  for (const [ref, known] of state.refs) {
    if (known.backendNodeId === element.backendNodeId) return ref;
  }
  const ref = `e${state.refs.size + 1}`;
  state.refs = new Map(state.refs).set(ref, element);
  return ref;
}

export function scrolledText(
  what: string,
  scroll: Exclude<BrowserScroll, { kind: "to" }>,
  done: Scrolled,
): string {
  const across = scroll.kind === "by" && (scroll.way === "left" || scroll.way === "right");
  const max = Math.max(0, Math.round(across ? done.max.x : done.max.y));
  const at = Math.min(max, Math.round(across ? done.at.x : done.at.y));
  const moved = Math.abs(across ? done.moved.x : done.moved.y);
  const where = `${what} is at ${at} of ${max}px`;
  if (moved < 1) {
    return max < 1 ? `${capital(what)} does not scroll that way.` : `Already there; ${where}.`;
  }
  const how =
    scroll.kind === "by" ? `${scroll.way} ${Math.round(moved)}px` : `to the ${scroll.end}`;
  return `Scrolled ${how}; ${where}.`;
}

export function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
