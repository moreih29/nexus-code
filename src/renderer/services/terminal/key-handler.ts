import { useTabsStore } from "../../state/stores/tabs";
import { copyTextViaIpc } from "../../utils/clipboard";
import { isMac, isWindows } from "../../utils/platform";
import type { TerminalLike } from "./controller-types";
import { requestTerminalReopen } from "./reopen-requests";

export interface KeyHost {
  term: TerminalLike;
  workspaceId: string;
  tabId: string;
  write: (data: string) => void;
  shellIsPowerShell: () => boolean;
  shellTakesHomeEnd: () => boolean;
  holdPaste: () => void;
}

function plain(event: KeyboardEvent): boolean {
  return !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
}

function onlyMeta(event: KeyboardEvent): boolean {
  return event.metaKey && !event.shiftKey && !event.ctrlKey && !event.altKey;
}

const LINE_START_END = ["\x01", "\x05"] as const;

function fullScreen(term: TerminalLike): boolean {
  return term.buffer.active.type === "alternate";
}

function homeEndKeys(term: TerminalLike): readonly [string, string] {
  return term.modes.applicationCursorKeysMode ? ["\x1bOH", "\x1bOF"] : ["\x1b[H", "\x1b[F"];
}

function stop(event: KeyboardEvent): false {
  event.preventDefault();
  event.stopPropagation();
  return false;
}

export function terminalKeyHandler(host: KeyHost): (event: KeyboardEvent) => boolean {
  const { term } = host;
  let reopenEnterHeld = false;
  return (event) => {
    if (event.type !== "keydown") return true;

    if (event.isComposing && event.keyCode === 91) return false;
    if (event.isComposing || event.keyCode === 229) return true;

    if (event.key === "Enter" && plain(event) && !event.defaultPrevented) {
      const tab = useTabsStore.getState().byWorkspace[host.workspaceId]?.[host.tabId];
      const ended = tab?.type === "terminal" && Boolean(tab.props.dead);
      if (!event.repeat) reopenEnterHeld = ended;
      if (ended || reopenEnterHeld) {
        if (!event.repeat) requestTerminalReopen(host.workspaceId, host.tabId);
        return stop(event);
      }
    }

    const copies = isMac() ? event.metaKey && !event.ctrlKey : event.metaKey || event.ctrlKey;
    if (copies && !event.altKey && event.key.toLowerCase() === "c") {
      const selection = term.getSelection();
      if (selection) {
        copyTextViaIpc(selection);
        if (event.ctrlKey) term.clearSelection();
        return stop(event);
      }
    }

    if (
      event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      event.keyCode === 86 &&
      isWindows()
    ) {
      if (host.shellIsPowerShell() && !term.modes.bracketedPasteMode) host.holdPaste();
      return false;
    }

    if (event.key === "Enter" && event.shiftKey) {
      host.write("\x1b\r");
      return stop(event);
    }

    if (host.shellTakesHomeEnd()) return true;
    const isHome =
      (event.key === "Home" && plain(event)) || (event.key === "ArrowLeft" && onlyMeta(event));
    const isEnd =
      (event.key === "End" && plain(event)) || (event.key === "ArrowRight" && onlyMeta(event));
    if (isHome || isEnd) {
      const keys = fullScreen(term) ? homeEndKeys(term) : LINE_START_END;
      setTimeout(() => host.write(isHome ? keys[0] : keys[1]), 0);
      return stop(event);
    }
    return true;
  };
}
