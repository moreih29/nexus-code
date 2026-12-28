import { ipcCallResult } from "../../ipc/client";
import { copyTextViaIpc } from "../../utils/clipboard";
import type { Disposable, TerminalLike } from "./controller-types";

// biome-ignore lint/suspicious/noControlCharactersInRegex: a file name can hold them
const CONTROL_CHARS = /[\x00-\x08\x0a-\x1f\x7f]/g;

function quotedPath(path: string, shell: string): string {
  const text = path.replace(CONTROL_CHARS, "");
  if (/^[\w./:@%+-]+$/.test(text)) return text;
  if (shell.startsWith("elvish")) return `'${text.replaceAll("'", "''")}'`;
  if (!text.includes("'") && !(shell.startsWith("xonsh") && text.includes("\\")))
    return `'${text}'`;
  return `"${text.replace(/["\\]/g, "\\$&")}"`;
}

export function escapeDroppedPath(path: string, shellPath?: string): string {
  const shell = shellPath?.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (shell === "powershell.exe" || shell === "pwsh.exe" || shell === "pwsh") {
    return /[\s'"`$&(){}[\];,@#|<>‘’‚‛]/.test(path)
      ? `'${path.replace(/['‘’‚‛]/g, "$&$&")}'`
      : path;
  }
  if (shell === "cmd.exe") {
    return /[\s&()[\]{}^=;!'+,`~]/.test(path) ? `"${path}"` : path;
  }
  if (/^(nu|xonsh|elvish)(\.exe)?$/.test(shell)) return quotedPath(path, shell);
  return path.replace(CONTROL_CHARS, "").replace(/[\s'"\\$`(){}[\]<>|&;*?!#~^=]/g, "\\$&");
}

const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Alt", "AltGraph", "Control", "Meta", "Shift"]);

export function installInputTracking(
  container: HTMLElement,
  onInput: () => void,
): (() => void) | undefined {
  if (typeof container.addEventListener !== "function") return undefined;
  const input = (): void => onInput();
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!MODIFIER_KEYS.has(event.key)) onInput();
  };
  container.addEventListener("keydown", onKeyDown, true);
  container.addEventListener("input", input, true);
  container.addEventListener("paste", input, true);
  return () => {
    container.removeEventListener("keydown", onKeyDown, true);
    container.removeEventListener("input", input, true);
    container.removeEventListener("paste", input, true);
  };
}

export interface FileDropHost {
  container: HTMLElement;
  disposed: () => boolean;
  shellPath: () => string | undefined;
  paste: (text: string) => void;
}

export function installFileDrop(host: FileDropHost): (() => void) | null {
  const el = host.container;
  if (typeof el.addEventListener !== "function") return null;

  const isFileDrag = (e: DragEvent): boolean =>
    e.dataTransfer != null && Array.from(e.dataTransfer.types).includes("Files");

  const onDragOver = (e: DragEvent): void => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  };

  const onDrop = (e: DragEvent): void => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (host.disposed() || !e.dataTransfer) return;

    const paths = Array.from(e.dataTransfer.files)
      .map((file) => window.files.getPathForFile(file))
      .filter((p) => p !== "")
      .map((p) => escapeDroppedPath(p, host.shellPath()));
    if (paths.length === 0) return;

    host.paste(paths.join(" "));
  };

  el.addEventListener("dragover", onDragOver);
  el.addEventListener("drop", onDrop);
  return () => {
    el.removeEventListener("dragover", onDragOver);
    el.removeEventListener("drop", onDrop);
  };
}

export interface HeldPasteHost {
  container: HTMLElement;
  term: TerminalLike;
  workspaceId: string;
  tabId: string;
  disposed: () => boolean;
  takeHeldPaste: () => boolean;
  write: (data: string) => void;
}

async function pasteToFront(host: HeldPasteHost, text: string): Promise<void> {
  let name = "";
  try {
    const result = await ipcCallResult("pty", "foregroundProcess", {
      workspaceId: host.workspaceId,
      tabId: host.tabId,
    });
    if (result.ok) name = result.value.name.trim();
  } catch {}
  if (host.disposed()) return;
  if (name === "" || /^(powershell|pwsh)$/i.test(name)) host.write("\x16");
  else if (text !== "") host.term.paste(text);
}

export function installHeldPaste(host: HeldPasteHost): (() => void) | null {
  const el = host.container;
  if (typeof el.addEventListener !== "function") return null;

  const onPaste = (e: ClipboardEvent): void => {
    if (!host.takeHeldPaste()) return;
    e.preventDefault();
    e.stopPropagation();
    void pasteToFront(host, e.clipboardData?.getData("text/plain") ?? "");
  };

  el.addEventListener("paste", onPaste, true);
  return () => el.removeEventListener("paste", onPaste, true);
}

export function installSelectionCopy(term: TerminalLike, disposed: () => boolean): Disposable {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listener = term.onSelectionChange(() => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (disposed()) return;
      const text = term.getSelection();
      if (text) copyTextViaIpc(text);
    }, 50);
  });
  return {
    dispose: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      listener.dispose();
    },
  };
}
