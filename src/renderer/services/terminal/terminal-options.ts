import type { ILinkHandler, ITerminalOptions, IWindowsPty } from "@xterm/xterm";
import type { ThemeId } from "../../../shared/design-tokens/themes";
import { TERMINAL_PALETTES } from "../../../shared/editor/terminal-palette";
import {
  resolvedTerminalCursorStyle,
  resolvedTerminalFontFamily,
  resolvedTerminalFontSize,
} from "../../state/stores/terminal";
import type { TerminalLike } from "./controller-types";

export const FOLLOWS_CURSOR = { windowsPty: {}, reflowCursorLine: true } as const;

export const TERMINAL_SCROLLBACK_LINES = 10_000;

export function terminalLinkHandler(
  term: () => Pick<TerminalLike, "element" | "getSelection"> | null,
  openLink: (url: string) => void,
): ILinkHandler {
  const showTarget = (url: string) => {
    const element = term()?.element;
    if (element) element.title = url;
  };
  return {
    activate: (_event, url) => {
      if (!term()?.getSelection()) openLink(url);
    },
    hover: (_event, url) => showTarget(url),
    leave: () => showTarget(""),
  };
}

export function terminalOptions(
  theme: ThemeId,
  linkHandler: ILinkHandler,
  windowsPty?: IWindowsPty,
): ITerminalOptions {
  return {
    cursorBlink: true,
    allowTransparency: true,
    allowProposedApi: true,
    scrollback: TERMINAL_SCROLLBACK_LINES,
    fontFamily: resolvedTerminalFontFamily(),
    fontSize: resolvedTerminalFontSize(),
    cursorStyle: resolvedTerminalCursorStyle(),
    theme: TERMINAL_PALETTES[theme],
    linkHandler,
    ...(windowsPty ? { windowsPty, reflowCursorLine: windowsPty.backend === undefined } : {}),
  };
}
