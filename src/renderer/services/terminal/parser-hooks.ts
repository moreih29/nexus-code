import { useTerminalProgressStore } from "../../state/stores/terminal-progress";
import { copyTextViaIpc } from "../../utils/clipboard";
import type { CsiParamsLike, Disposable, TerminalLike } from "./controller-types";
import { clipboardTextOf } from "./osc-clipboard";
import { progressOf, type TerminalProgress } from "./osc-progress";

const FOCUS_REPORTING_MODE = 1004;
const BRACKETED_PASTE_MODE = 2004;
const CURSOR_MODE = 25;
const FOCUS_REPORT_DELAY_MS = 250;
const FOCUS_OUT_REPORT = "\x1b[O";

export function hasKeyboardFocus(term: Pick<TerminalLike, "textarea">): boolean {
  return (
    document.hasFocus() && term.textarea !== undefined && document.activeElement === term.textarea
  );
}

const OSC_CURSOR_KEYWORDS: ReadonlySet<string> = new Set([
  "auto",
  "default",
  "none",
  "context-menu",
  "help",
  "pointer",
  "progress",
  "wait",
  "cell",
  "crosshair",
  "text",
  "vertical-text",
  "alias",
  "copy",
  "move",
  "no-drop",
  "not-allowed",
  "grab",
  "grabbing",
  "all-scroll",
  "col-resize",
  "row-resize",
  "n-resize",
  "e-resize",
  "s-resize",
  "w-resize",
  "ne-resize",
  "nw-resize",
  "se-resize",
  "sw-resize",
  "ew-resize",
  "ns-resize",
  "nesw-resize",
  "nwse-resize",
  "zoom-in",
  "zoom-out",
]);

export function oscCursorStyle(data: string): string {
  const keyword = data.trim().toLowerCase();
  return OSC_CURSOR_KEYWORDS.has(keyword) ? keyword : "";
}

const CURSOR_POSITION_QUERY = 6;
const CURSOR_ANSWER_MS = 1000;

function ignoreCursorMovesFromBeforeAResize(term: TerminalLike): Disposable[] {
  let answered: { row: number; column: number; cols: number; rows: number; at: number } | null =
    null;
  return [
    term.parser.registerCsiHandler({ final: "n" }, (params) => {
      if (params[0] !== CURSOR_POSITION_QUERY) return false;
      const { cursorX = 0, cursorY = 0 } = term.buffer.active;
      const { cols, rows } = term;
      answered = { row: cursorY + 1, column: cursorX + 1, cols, rows, at: performance.now() };
      return false;
    }),
    term.parser.registerCsiHandler({ final: "H" }, (params) => {
      const last = answered;
      answered = null;
      if (!last || performance.now() - last.at > CURSOR_ANSWER_MS) return false;
      const resized = last.cols !== term.cols || last.rows !== term.rows;
      return resized && (params[0] || 1) === last.row && (params[1] || 1) === last.column;
    }),
  ];
}

export function installCursorTracking(
  term: TerminalLike,
  setHidden: (hidden: boolean) => void,
): Disposable[] {
  setHidden(false);
  const cursorShown = (shown: boolean) => (params: CsiParamsLike) => {
    if (params.includes(CURSOR_MODE)) setHidden(!shown);
    return false;
  };
  const reset = () => {
    setHidden(false);
    return false;
  };
  return [
    ...ignoreCursorMovesFromBeforeAResize(term),
    term.parser.registerCsiHandler({ prefix: "?", final: "h" }, cursorShown(true)),
    term.parser.registerCsiHandler({ prefix: "?", final: "l" }, cursorShown(false)),
    term.parser.registerCsiHandler({ intermediates: "!", final: "p" }, reset),
    term.parser.registerEscHandler({ final: "c" }, reset),
  ];
}

export interface FocusReportHost {
  term: TerminalLike;
  write: (data: string) => void;
  disposed: () => boolean;
  replaying: () => boolean;
}

export function installFocusReport(host: FocusReportHost): Disposable {
  const { term } = host;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const handler = term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
    const listening =
      params.includes(FOCUS_REPORTING_MODE) ||
      (params.includes(BRACKETED_PASTE_MODE) && term.modes.sendFocusMode);
    if (!host.replaying() && listening) {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!host.disposed() && term.modes.sendFocusMode && !hasKeyboardFocus(term)) {
          host.write(FOCUS_OUT_REPORT);
        }
      }, FOCUS_REPORT_DELAY_MS);
    }
    return false;
  });
  return {
    dispose: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      handler.dispose();
    },
  };
}

export interface OscHost {
  term: TerminalLike;
  tabId: string;
  disposed: () => boolean;
  replaying: () => boolean;
  setProgress: (next: TerminalProgress | null) => void;
}

export function installOscHandlers(host: OscHost): Disposable[] {
  const { term } = host;
  const writeClipboardFromBase64 = (b64: string): void => {
    if (!hasKeyboardFocus(term)) return;
    const text = clipboardTextOf(b64);
    if (text !== null) copyTextViaIpc(text);
  };
  return [
    term.parser.registerOscHandler(52, (data) => {
      const semi = data.indexOf(";");
      if (semi < 0) return true;
      const payload = data.slice(semi + 1);
      if (payload === "" || payload === "?") return true;
      writeClipboardFromBase64(payload);
      return true;
    }),
    term.parser.registerOscHandler(7, () => true),
    term.parser.registerOscHandler(22, (data) => {
      const el = term.element;
      if (el) el.style.cursor = oscCursorStyle(data);
      return true;
    }),
    term.parser.registerOscHandler(133, (data) => {
      if (!host.replaying() && (data.startsWith("A") || data.startsWith("D")))
        host.setProgress(null);
      return true;
    }),
    term.parser.registerOscHandler(9, (data) => {
      const store = useTerminalProgressStore.getState();
      const next = progressOf(data, store.byTab[host.tabId] ?? null);
      if (next === undefined) return false;
      if (!host.replaying() && !host.disposed()) host.setProgress(next);
      return true;
    }),
    term.parser.registerOscHandler(1337, (data) => {
      if (data.startsWith("Copy=")) {
        const rest = data.slice("Copy=".length);
        const colon = rest.indexOf(":");
        if (colon >= 0) writeClipboardFromBase64(rest.slice(colon + 1));
      }
      return true;
    }),
  ];
}
