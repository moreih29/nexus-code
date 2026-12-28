import i18next from "i18next";
import type { ThemeId } from "../../../shared/design-tokens/themes";
import { TERMINAL_PALETTES } from "../../../shared/editor/terminal-palette";
import { createLogger } from "../../../shared/log/renderer";
import { isLoginShell } from "../../../shared/pty/login-shell";
import {
  resolvedTerminalCursorStyle,
  resolvedTerminalFontFamily,
  resolvedTerminalFontLigatures,
  resolvedTerminalFontSize,
} from "../../state/stores/terminal";
import { useTerminalProgressStore } from "../../state/stores/terminal-progress";
import { type AnsiScreen, bufferAnsi, bufferScreen } from "./buffer-ansi";
import {
  bufferText,
  currentThemeId,
  defaultTerminalControllerDeps,
  errorReason,
  LEAVE_FULL_SCREEN,
  LEAVE_PROGRAM_MODES,
  loadLigatures,
  reportMissingShell,
  spawnFailedLine,
  type TerminalControllerDeps,
} from "./controller-support";
import type {
  CreateLigaturesAddon,
  Disposable,
  FitAddonLike,
  ResizeObserverLike,
  TerminalLike,
} from "./controller-types";
import { installCursorBlink } from "./cursor-blink";
import {
  installFileDrop,
  installHeldPaste,
  installInputTracking,
  installSelectionCopy,
} from "./dom-hooks";
import { TopRowKeeper } from "./keep-top-row";
import { terminalKeyHandler } from "./key-handler";
import type { TerminalProgress } from "./osc-progress";
import { installCursorTracking, installFocusReport, installOscHandlers } from "./parser-hooks";
import { ReplayWriter } from "./replay-writer";
import { restWhileHidden } from "./rest-while-hidden";
import { FOLLOWS_CURSOR, terminalLinkHandler, terminalOptions } from "./terminal-options";
import { TerminalSignals } from "./terminal-signals";
import { installTitleSync } from "./title-sync";
import type {
  PtyClient,
  SpawnedSession,
  TerminalController,
  TerminalControllerOptions,
  TerminalDimensions,
  TerminalInputCheckpoint,
} from "./types";
import { installWebLinks, rowUrlsOf } from "./web-links";

export { bufferText, type TerminalControllerDeps } from "./controller-support";
export { escapeDroppedPath } from "./dom-hooks";
export { oscCursorStyle } from "./parser-hooks";
export {
  classifyOscTitle,
  foregroundConfirmsTitle,
  isShellPromptLikeTitle,
  type OscTitleAction,
} from "./title-sync";
export { isLoginShell };

const log = createLogger("terminal");

export const TERMINAL_REOPENED_SEPARATOR = "─────────────  reopened  ─────────────";

const STALE_PROGRESS_MS = 10 * 60_000;

class XtermTerminalController implements TerminalController {
  private disposed = false;
  private sandboxSessionId = crypto.randomUUID();
  private shellPath: string | undefined;
  private shellIsPowerShell = false;
  private heldPaste = false;
  private shellTakesHomeEnd = false;
  term: TerminalLike | null = null;
  private fitAddon: FitAddonLike | null = null;
  private ligaturesAddon: Disposable | null = null;
  private cursorHidden = false;
  private cursorBlink: ReturnType<typeof installCursorBlink> | undefined;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanups: Array<() => void> = [];
  private resizeObserver: ResizeObserverLike | null = null;
  private readonly topRow = new TopRowKeeper(() => !this.disposed && !this.replay.holdsSize);
  private pendingRaf: number | null = null;
  private lastDims: TerminalDimensions | null = null;
  private viewerDims: TerminalDimensions | null = null;
  private ptyClient: PtyClient | null = null;
  private readonly replay = new ReplayWriter((size) => {
    this.lastDims = size;
    this.runFit();
  });
  private readonly signals = new TerminalSignals();
  private focusOnOpen: (() => boolean) | null = null;

  constructor(
    private readonly options: TerminalControllerOptions,
    private readonly deps: TerminalControllerDeps,
  ) {
    this.initialize().catch((error: unknown) => {
      if (!this.disposed) {
        const reason = errorReason(error);
        this.term?.write(`\r\n[${i18next.t("common:terminal.init_failed", { reason })}]\r\n`);
      }
    });
  }

  refresh(): void {
    const term = this.disposed ? null : this.term;
    if (!term) return;
    const el = term.element;
    if (el) {
      term.open(el);
    }
    this.runFit();
    term.refresh(0, term.rows - 1);
  }

  focus(wanted: () => boolean = () => true): void {
    if (this.disposed) return;
    if (this.term) this.term.focus();
    else this.focusOnOpen = wanted;
  }

  readText(lines: number, ansi = false): string {
    const { term } = this;
    const buffer = term?.buffer.active;
    if (!term || !buffer?.getLine || buffer.length === undefined) return "";
    return ansi ? bufferAnsi(buffer, lines, rowUrlsOf(term)) : bufferText(buffer, lines);
  }

  readScreen(lines: number): AnsiScreen {
    const { term } = this;
    const buffer = term?.buffer.active;
    if (!term || !buffer?.getLine || buffer.length === undefined) return { text: "" };
    const { cursorX, cursorY, baseY } = buffer;
    const shown = !this.cursorHidden && cursorX !== undefined && cursorY !== undefined;
    const cursor = shown ? { row: (baseY ?? 0) + cursorY, cell: cursorX } : null;
    return bufferScreen(buffer, lines, cursor, rowUrlsOf(term));
  }

  nextOutput(timeoutMs: number): Promise<boolean> {
    return this.signals.nextOutput(timeoutMs);
  }

  onOutput(listener: (ended: boolean) => void): () => void {
    return this.signals.onOutput(listener);
  }

  getInputCheckpoint(): TerminalInputCheckpoint {
    return this.signals.inputCheckpoint();
  }

  onInput(listener: () => void): () => void {
    return this.signals.onInput(listener);
  }

  private noteInput(): void {
    this.cursorBlink?.reset();
    this.signals.inputTaken();
  }

  input(text: string, mode: "paste" | "keys"): boolean {
    const term = this.term;
    const ptyClient = this.ptyClient;
    if (this.disposed || !term || !ptyClient) return false;
    if (text !== "") this.noteInput();
    if (mode === "paste") term.paste(text);
    else ptyClient.write(text);
    return true;
  }

  whenReady(timeoutMs: number): Promise<boolean> {
    return this.signals.whenReady(timeoutMs);
  }

  bracketedPaste(): boolean {
    return this.term?.modes.bracketedPasteMode ?? false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.setProgress(null);
    this.signals.end();

    if (this.pendingRaf != null) {
      this.deps.cancelAnimationFrame(this.pendingRaf);
      this.pendingRaf = null;
    }

    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    this.cursorBlink?.dispose();
    this.cursorBlink = undefined;
    this.ptyClient?.dispose();
    this.ptyClient = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.disposeLigatures();
    this.fitAddon?.dispose();
    this.fitAddon = null;
    this.term?.dispose();
    this.term = null;
  }

  get sandboxSession(): string | null {
    return this.disposed ? null : this.sandboxSessionId;
  }

  async reopen(): Promise<void> {
    if (this.disposed) throw new Error("terminal disposed");
    const term = this.term;
    const ptyClient = this.ptyClient;
    if (!term || !ptyClient) throw new Error("terminal unavailable");

    const dimensions = this.currentDimensions();
    const result = await ptyClient.spawn(dimensions);
    if (result === null) return;
    this.noteInput();
    this.noteSpawned(result);
    if (term.buffer.active.type === "alternate") term.write(LEAVE_FULL_SCREEN);
    term.write(`\r\n${TERMINAL_REOPENED_SEPARATOR}\r\n`);
  }

  private noteSpawned(result: SpawnedSession): void {
    this.sandboxSessionId = crypto.randomUUID();
    if (result.followsCursor && this.term) Object.assign(this.term.options, FOLLOWS_CURSOR);
    if (result.missingShell !== undefined) reportMissingShell(result.missingShell);
    if (result.shellPath !== undefined) {
      this.shellPath = result.shellPath;
      this.shellIsPowerShell = /(^|[\\/])(powershell|pwsh)\.exe$/i.test(result.shellPath);
      this.shellTakesHomeEnd = /(^|[\\/])(cmd|powershell|pwsh)\.exe$/i.test(result.shellPath);
    }
  }

  applyTheme(themeId: ThemeId): void {
    const term = this.disposed ? null : this.term;
    if (!term) return;
    term.options.theme = TERMINAL_PALETTES[themeId];
  }

  applyTerminalSettings(): void {
    const term = this.disposed ? null : this.term;
    if (!term) return;
    term.options.fontSize = resolvedTerminalFontSize();
    term.options.cursorStyle = resolvedTerminalCursorStyle();
    term.options.fontFamily = resolvedTerminalFontFamily();
    this.disposeLigatures();
    if (resolvedTerminalFontLigatures()) {
      void loadLigatures(this.deps).then((create) => this.applyLigatures(term, create));
    }
    this.runFit();
  }

  private async initialize(): Promise<void> {
    const fontsReady = this.deps.waitForTerminalFonts(resolvedTerminalFontSize());
    let createLigatures: CreateLigaturesAddon | undefined;
    if (resolvedTerminalFontLigatures()) {
      [, createLigatures] = await Promise.all([fontsReady, loadLigatures(this.deps)]);
    } else {
      await fontsReady;
      if (!this.disposed && resolvedTerminalFontLigatures()) {
        createLigatures = await loadLigatures(this.deps);
      }
    }
    if (this.disposed) return;

    const links = terminalLinkHandler(
      () => this.term,
      (url) => this.options.openLink?.(url),
    );
    const term = this.deps.createTerminal(
      terminalOptions(currentThemeId(), links, this.options.windowsPty),
    );
    this.term = term;

    const onTheme = (e: Event) => {
      const themeId = (e as CustomEvent<{ themeId: ThemeId }>).detail?.themeId;
      if (themeId) this.applyTheme(themeId);
    };
    const onSettings = () => this.applyTerminalSettings();
    document.documentElement.addEventListener("nexus:theme-changed", onTheme);
    window.addEventListener("nexus:terminal-settings-changed", onSettings);
    this.cleanups.push(
      () => document.documentElement.removeEventListener("nexus:theme-changed", onTheme),
      () => window.removeEventListener("nexus:terminal-settings-changed", onSettings),
    );

    const fitAddon = this.deps.createFitAddon();
    this.fitAddon = fitAddon;
    term.loadAddon(fitAddon);
    term.open(this.options.container);
    if (term.element && term.textarea) {
      this.cursorBlink = installCursorBlink(term.element, term.textarea);
    }
    if (this.focusOnOpen) {
      const wanted = this.focusOnOpen;
      this.focusOnOpen = null;
      if (wanted()) term.focus();
    }
    this.applyLigatures(term, createLigatures);

    const initialDimensions = this.currentDimensions();

    const ptyClient = this.deps.createPtyClient({
      workspaceId: this.options.workspaceId,
      tabId: this.options.tabId,
      cwd: this.options.cwd,
      shell: this.options.shell,
      ...(this.options.profile !== undefined ? { profile: this.options.profile } : {}),
      onData: (chunk, replay) => {
        this.signals.startingOutput();
        if (replay) return this.replay.write(term, chunk, replay);
        this.replay.writeLive(term, chunk, () => this.signals.outputShown());
        this.signals.outputArrived();
      },
      onExit: (args) => {
        this.setProgress(null);
        term.write(LEAVE_PROGRAM_MODES);
        this.options.onExit?.(args);
      },
    });
    this.ptyClient = ptyClient;

    const data = term.onData((data) => {
      if (this.replay.writing) return;
      if (data.includes("\x03")) this.setProgress(null);
      ptyClient.write(data);
    });

    const { workspaceId, tabId } = this.options;
    const disposed = () => this.disposed;
    const replaying = () => this.replay.writing;
    const write = (data: string) => ptyClient.write(data);
    const inputs = installInputTracking(this.options.container, () => this.noteInput());
    const drop = installFileDrop({
      container: this.options.container,
      disposed,
      shellPath: () => this.shellPath,
      paste: (text) => this.input(text, "paste"),
    });
    const paste = installHeldPaste({
      container: this.options.container,
      term,
      workspaceId,
      tabId,
      disposed,
      takeHeldPaste: () => {
        const held = this.heldPaste;
        this.heldPaste = false;
        return held;
      },
      write: (data) => this.ptyClient?.write(data),
    });

    const parsed = [
      ...installTitleSync({ term, workspaceId, tabId, disposed }),
      ...installCursorTracking(term, (hidden) => {
        this.cursorHidden = hidden;
      }),
      installWebLinks(term, links),
      installFocusReport({ term, write, disposed, replaying }),
      ...installOscHandlers({
        term,
        tabId,
        disposed,
        replaying,
        setProgress: (next) => this.setProgress(next),
      }),
    ];

    const selection = installSelectionCopy(term, disposed);
    this.cleanups.push(
      ...[inputs, drop, paste].filter((cleanup) => cleanup != null),
      ...[data, selection, ...parsed].map((d) => () => d.dispose()),
    );

    term.attachCustomKeyEventHandler(
      terminalKeyHandler({
        term,
        workspaceId,
        tabId,
        write,
        shellIsPowerShell: () => this.shellIsPowerShell,
        shellTakesHomeEnd: () => this.shellTakesHomeEnd,
        holdPaste: () => {
          this.heldPaste = true;
          setTimeout(() => {
            this.heldPaste = false;
          }, 0);
        },
      }),
    );

    if (this.options.autoSpawn !== false) {
      ptyClient
        .spawn(initialDimensions)
        .then((result) => {
          if (!result) {
            this.signals.markReady();
            return;
          }
          this.noteSpawned(result);
          this.signals.spawned();
        })
        .catch((error: unknown) => {
          this.signals.markReady();
          if (!this.disposed) term.write(spawnFailedLine(error));
        });
    } else {
      this.signals.markReady();
    }

    this.resizeObserver = this.deps.createResizeObserver(() => {
      restWhileHidden(term.element, this.options.container);
      this.pendingRaf ??= this.deps.requestAnimationFrame(() => {
        this.pendingRaf = null;
        this.runFit();
      });
    });
    this.resizeObserver.observe(this.options.container);

    if (this.disposed) this.dispose();
  }

  private setProgress(next: TerminalProgress | null): void {
    if (this.progressTimer !== null) clearTimeout(this.progressTimer);
    this.progressTimer =
      next === null ? null : setTimeout(() => this.setProgress(null), STALE_PROGRESS_MS);
    useTerminalProgressStore.getState().setProgress(this.options.tabId, next);
  }

  private applyLigatures(term: TerminalLike, create: CreateLigaturesAddon | undefined): void {
    if (!create || this.disposed || this.ligaturesAddon || !resolvedTerminalFontLigatures()) return;
    try {
      const addon = create();
      term.loadAddon(addon);
      this.ligaturesAddon = addon;
    } catch (e) {
      log.warn(`ligatures addon failed to activate: ${errorReason(e)}`);
    }
  }

  private disposeLigatures(): void {
    this.ligaturesAddon?.dispose();
    this.ligaturesAddon = null;
  }

  private fitToContainer(): TerminalDimensions | null {
    const { clientWidth, clientHeight } = this.options.container;
    const dimensions = clientWidth && clientHeight ? this.fitAddon?.proposeDimensions() : undefined;
    if (!dimensions) return null;
    const term = this.replay.holdsSize ? null : this.term;
    if (term) this.topRow.resize(term, () => this.fitAddon?.fit());
    return { cols: dimensions.cols, rows: dimensions.rows };
  }

  fitTo(dimensions: TerminalDimensions): boolean {
    this.viewerDims = dimensions;
    if (!this.term || this.fitToContainer()) return false;
    this.applyDims(dimensions);
    return true;
  }

  private currentDimensions(): TerminalDimensions {
    const dimensions = this.fitToContainer() ?? this.lastDims ?? { cols: 80, rows: 24 };
    this.lastDims = dimensions;
    return dimensions;
  }

  private runFit(): void {
    const dimensions = this.fitToContainer() ?? this.viewerDims;
    if (dimensions) this.applyDims(dimensions);
  }

  private applyDims(dimensions: TerminalDimensions): void {
    if (this.replay.holdsSize) return;
    if (this.lastDims?.cols === dimensions.cols && this.lastDims.rows === dimensions.rows) return;
    const { term } = this;
    if (term) this.topRow.resize(term, () => term.resize(dimensions.cols, dimensions.rows));
    this.lastDims = dimensions;
    this.ptyClient?.resize(dimensions);
  }
}

export function createTerminalController(
  options: TerminalControllerOptions,
  deps: TerminalControllerDeps = defaultTerminalControllerDeps,
): TerminalController {
  return new XtermTerminalController(options, deps);
}
