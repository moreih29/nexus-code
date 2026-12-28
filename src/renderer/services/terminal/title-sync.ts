import { isLoginShell } from "../../../shared/pty/login-shell";
import { ipcCallResult } from "../../ipc/client";
import { useTabsStore } from "../../state/stores/tabs";
import type { CsiParamsLike, Disposable, TerminalLike } from "./controller-types";

export function isShellPromptLikeTitle(title: string): boolean {
  if (title.includes("/") || title.includes("\\")) return true;
  if (title.startsWith("~")) return true;
  if (title.includes("@") && title.includes(":")) return true;
  return false;
}

export type OscTitleAction = "ignore" | "apply" | "clear" | "confirm";

export function classifyOscTitle(
  title: string,
  bufferType: "normal" | "alternate",
): OscTitleAction {
  if (bufferType === "alternate") {
    return isShellPromptLikeTitle(title) ? "ignore" : "apply";
  }
  if (isShellPromptLikeTitle(title)) return "clear";
  return "confirm";
}

const REMOTE_LOGINS: ReadonlySet<string> = new Set([
  "ssh",
  "autossh",
  "mosh",
  "mosh-client",
  "et",
  "telnet",
]);

export function foregroundConfirmsTitle(foregroundName: string): boolean {
  const name = foregroundName.trim();
  return name !== "" && !isLoginShell(name) && !REMOTE_LOGINS.has(name.toLowerCase());
}

const ALT_SCREEN_MODES: ReadonlySet<number> = new Set([47, 1047, 1049]);

function switchesAltScreen(params: CsiParamsLike): boolean {
  return params.some((entry) => typeof entry === "number" && ALT_SCREEN_MODES.has(entry));
}

export interface TitleHost {
  term: TerminalLike;
  workspaceId: string;
  tabId: string;
  disposed: () => boolean;
}

export function installTitleSync(host: TitleHost): Disposable[] {
  const { term, workspaceId, tabId } = host;
  let changes = 0;
  const setTitle = (title: string | null) =>
    useTabsStore.getState().setProcessTitle(workspaceId, tabId, title);
  const foreground = () => ipcCallResult("pty", "foregroundProcess", { workspaceId, tabId });

  const titles = term.onTitleChange((title) => {
    if (host.disposed()) return;
    const count = ++changes;
    const action = classifyOscTitle(title, term.buffer.active.type);
    if (action === "ignore") return;
    if (title.trim() === "") return setTitle(null);
    if (action === "clear") return setTitle(null);
    if (action === "apply") return setTitle(title);
    void (async () => {
      const result = await foreground();
      if (host.disposed() || !result.ok || count !== changes) return;
      if (foregroundConfirmsTitle(result.value.name)) setTitle(title);
    })().catch(() => {});
  });

  const enter = term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
    if (!switchesAltScreen(params) || host.disposed()) return false;
    const count = ++changes;
    void (async () => {
      const result = await foreground();
      if (host.disposed() || !result.ok || count !== changes) return;
      const name = result.value.name.trim();
      if (name !== "") setTitle(name);
    })().catch(() => {});
    return false;
  });

  const exit = term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
    if (!switchesAltScreen(params)) return false;
    changes++;
    if (!host.disposed()) setTitle(null);
    return false;
  });

  return [titles, enter, exit];
}
