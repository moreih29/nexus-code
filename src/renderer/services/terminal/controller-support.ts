import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import i18next from "i18next";
import { DEFAULT_THEME, THEMES } from "../../../shared/design-tokens";
import type { ThemeId } from "../../../shared/design-tokens/themes";
import { createLogger } from "../../../shared/log/renderer";
import type {
  BufferLike,
  CreateLigaturesAddon,
  FitAddonLike,
  ResizeObserverLike,
  TerminalLike,
} from "./controller-types";
import { createPtyClient } from "./pty-client";
import type { PtyClient, PtyClientOptions } from "./types";

const log = createLogger("terminal");

const reportedMissingShells = new Set<string>();

export function reportMissingShell(name: string): void {
  if (reportedMissingShells.has(name)) return;
  reportedMissingShells.add(name);
  const message =
    name === ""
      ? i18next.t("common:terminal.shell_removed")
      : i18next.t("common:terminal.shell_missing", { name });
  void import("../../components/ui/toast").then(({ showToast }) =>
    showToast({ kind: "warning", message }),
  );
}

export interface TerminalControllerDeps {
  waitForTerminalFonts: (fontSize: number) => Promise<void>;
  createTerminal: (options: ConstructorParameters<typeof Terminal>[0]) => TerminalLike;
  createFitAddon: () => FitAddonLike;
  loadLigaturesAddon: () => Promise<CreateLigaturesAddon>;
  createPtyClient: (options: PtyClientOptions) => PtyClient;
  createResizeObserver: (callback: ResizeObserverCallback) => ResizeObserverLike;
  requestAnimationFrame: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame: (handle: number) => void;
}

async function waitForTerminalFonts(fontSize: number): Promise<void> {
  try {
    await Promise.allSettled([
      document.fonts.load(`${fontSize}px "JetBrains Mono Nerd Font"`),
      document.fonts.load(`${fontSize}px "Sarasa Term K"`),
      document.fonts.load(`${fontSize}px "D2CodingLigature Nerd Font"`),
    ]);
  } catch {}
}

export const defaultTerminalControllerDeps: TerminalControllerDeps = {
  waitForTerminalFonts,
  createTerminal: (options) => new Terminal(options) as unknown as TerminalLike,
  createFitAddon: () => new FitAddon(),
  loadLigaturesAddon: async () => {
    const { LigaturesAddon } = await import("@xterm/addon-ligatures");
    return () => new LigaturesAddon();
  },
  createPtyClient,
  createResizeObserver: (callback) => new ResizeObserver(callback),
  requestAnimationFrame: (callback) => requestAnimationFrame(callback),
  cancelAnimationFrame: (handle) => cancelAnimationFrame(handle),
};

export function currentThemeId(): ThemeId {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr !== null && attr in THEMES) {
    return attr as ThemeId;
  }
  return DEFAULT_THEME;
}

export const AGENT_SPAWN_FAILURE_LEAD = /^failed to spawn PTY: /;

export async function loadLigatures(
  deps: TerminalControllerDeps,
): Promise<CreateLigaturesAddon | undefined> {
  try {
    return await deps.loadLigaturesAddon();
  } catch (error) {
    log.warn(`ligatures addon failed to load: ${errorReason(error)}`);
  }
}

export function spawnFailedLine(error: unknown): string {
  const reason = errorReason(error).replace(AGENT_SPAWN_FAILURE_LEAD, "");
  return `\r\n[${i18next.t("common:terminal.spawn_failed", { reason })}]\r\n`;
}

export function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function bufferText(buffer: BufferLike, lines: number): string {
  const out: string[] = [];
  const length = buffer.length ?? 0;
  for (let y = 0; y < length; y++) {
    const line = buffer.getLine?.(y);
    if (!line) continue;
    const text = line.translateToString(true);
    if (line.isWrapped && out.length > 0) out[out.length - 1] += text;
    else out.push(text);
  }
  while (out.length > 0 && out[out.length - 1]?.trim() === "") out.pop();
  return out.slice(-lines).join("\n");
}
