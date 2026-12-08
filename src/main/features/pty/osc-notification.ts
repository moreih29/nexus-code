import { createLogger } from "../../../shared/log/main";
import { tryGetMainT } from "../../i18n";
import { broadcast } from "../../infra/ipc-router/index";
import {
  keepShownNotification,
  showDesktopNotification,
} from "../../infra/platform/desktop-notifications";

export interface OscNotification {
  kind: "osc9" | "osc99" | "osc777";
  title?: string;
  body: string;
}

const log = createLogger("osc-notification");

export interface WorkspaceNameLookup {
  getName(id: string): string | null;
}

export interface OscNotificationDispatcherDeps {
  workspaceManager: WorkspaceNameLookup;
  getFocusedWindow: () => import("electron").BrowserWindow | null;
  isActiveTab?: (workspaceId: string, tabId: string) => boolean;
  notificationsEnabled?: () => boolean;
  connectWorkspace?: (workspaceId: string) => Promise<void>;
  focusMainWindow?: () => void;
  electronNotificationCtor?: typeof import("electron").Notification;
  broadcastFn?: (channel: string, event: string, args: unknown) => void;
}

const OSC_START = "\x1b]";
const MAX_HELD_CHARS = 8192;
const CONEMU_OSC9_RE = /^(?:[1-9]|1[0-2])(?:;|$)/;
const KITTY_PARTS = new Set(["title", "body"]);
const MAX_KITTY_DRAFTS = 16;

interface KittyDraft {
  title: string;
  body: string;
}

function fieldsOf(metadata: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const pair of metadata.split(":")) {
    const at = pair.indexOf("=");
    if (at > 0) fields.set(pair.slice(0, at), pair.slice(at + 1));
  }
  return fields;
}

function notice(
  title: string,
  body: string,
  kind: OscNotification["kind"],
): OscNotification | null {
  if (body === "" && title === "") return null;
  if (body === "") return { kind, body: title };
  return title === "" ? { kind, body } : { kind, title, body };
}

export class OscNotificationReader {
  private held = "";
  private readonly kitty = new Map<string, KittyDraft>();

  push(chunk: string): OscNotification[] {
    const text = this.held + chunk;
    this.held = "";
    const results: OscNotification[] = [];
    let bell = -2;
    let from = text.indexOf(OSC_START);
    while (from !== -1) {
      if (bell !== -1 && bell < from + 2) bell = text.indexOf("\x07", from + 2);
      const esc = text.indexOf("\x1b", from + 2);
      const end = bell === -1 ? esc : esc === -1 ? bell : Math.min(bell, esc);
      if (end === -1 || (end === esc && end === text.length - 1)) {
        if (text.length - from <= MAX_HELD_CHARS) this.held = text.slice(from);
        break;
      }
      const terminated = end === bell || text[end + 1] === "\\";
      if (terminated) {
        const found = this.read(text.slice(from + 2, end));
        if (found) results.push(found);
      }
      from = text.indexOf(OSC_START, terminated && end === esc ? end + 2 : end);
    }
    return results;
  }

  private read(content: string): OscNotification | null {
    if (content.startsWith("9;")) {
      const body = content.slice(2);
      return CONEMU_OSC9_RE.test(body) ? null : notice("", body, "osc9");
    }
    if (content.startsWith("777;notify;")) {
      const rest = content.slice("777;notify;".length);
      const at = rest.indexOf(";");
      if (at === -1) return null;
      return notice(rest.slice(0, at), rest.slice(at + 1), "osc777");
    }
    if (content.startsWith("99;")) {
      const rest = content.slice(3);
      const at = rest.indexOf(";");
      if (at === -1) return null;
      return this.readKitty(fieldsOf(rest.slice(0, at)), rest.slice(at + 1));
    }
    return null;
  }

  private readKitty(fields: Map<string, string>, payload: string): OscNotification | null {
    const part = fields.get("p") ?? "title";
    if (!KITTY_PARTS.has(part)) return null;
    const id = fields.get("i") ?? "";
    const text =
      fields.get("e") === "1" ? Buffer.from(payload, "base64").toString("utf8") : payload;
    const draft = this.kitty.get(id) ?? { title: "", body: "" };
    if (part === "title") draft.title += text;
    else draft.body += text;
    if (fields.get("d") === "0") {
      if (draft.title.length + draft.body.length > MAX_HELD_CHARS) {
        this.kitty.delete(id);
        return null;
      }
      this.kitty.delete(id);
      if (this.kitty.size >= MAX_KITTY_DRAFTS) {
        const oldest = this.kitty.keys().next().value;
        if (oldest !== undefined) this.kitty.delete(oldest);
      }
      this.kitty.set(id, draft);
      return null;
    }
    this.kitty.delete(id);
    return notice(draft.title, draft.body, "osc99");
  }
}

export function extractOscNotifications(chunk: string): OscNotification[] {
  if (!chunk.includes(OSC_START)) return [];
  return new OscNotificationReader().push(chunk);
}

export class OscNotificationDispatcher {
  private readonly deps: OscNotificationDispatcherDeps;
  private readonly readers = new Map<string, OscNotificationReader>();

  constructor(deps: OscNotificationDispatcherDeps) {
    this.deps = deps;
  }

  forget(workspaceId: string, tabId: string): void {
    this.readers.delete(`${workspaceId}:${tabId}`);
  }

  handleChunk(workspaceId: string, tabId: string, chunk: string): void {
    const key = `${workspaceId}:${tabId}`;
    let reader = this.readers.get(key);
    if (!reader) {
      if (!chunk.includes(OSC_START)) return;
      reader = new OscNotificationReader();
      this.readers.set(key, reader);
    }
    const notifications = reader.push(chunk);
    if (notifications.length === 0) return;

    const { workspaceManager, getFocusedWindow, isActiveTab, notificationsEnabled } = this.deps;
    if (notificationsEnabled?.() === false) return;

    const focusedWindow = getFocusedWindow();
    const isAppFocused = focusedWindow !== null && !focusedWindow.isMinimized();
    if (isAppFocused && (isActiveTab?.(workspaceId, tabId) ?? true)) return;

    const _t = tryGetMainT();
    const workspaceName =
      workspaceManager.getName(workspaceId) ??
      (_t ? _t("common:claudeNotification.terminalFallback") : "Terminal");

    const broadcastFn = this.deps.broadcastFn ?? broadcast;

    for (const notification of notifications) {
      this.fireOsNotification(workspaceId, tabId, workspaceName, notification, broadcastFn);
    }
  }

  private fireOsNotification(
    workspaceId: string,
    tabId: string,
    workspaceName: string,
    notification: OscNotification,
    broadcastFn: (channel: string, event: string, args: unknown) => void,
  ): void {
    const NotificationCtor =
      this.deps.electronNotificationCtor ??
      (require("electron") as typeof import("electron")).Notification;

    const title = notification.title
      ? `[${workspaceName}] ${notification.title}`
      : `[${workspaceName}]`;

    showDesktopNotification(() => {
      const n = new NotificationCtor({ title, body: notification.body });

      n.on("click", () => {
        this.deps.focusMainWindow?.();

        this.deps.connectWorkspace?.(workspaceId)?.catch((err) => {
          log.warn(`connectWorkspace failed: ${(err as Error).message}`);
        });

        broadcastFn("pty", "notificationClick", { workspaceId, tabId });
      });

      keepShownNotification(n);
      n.show();
    });
  }
}
