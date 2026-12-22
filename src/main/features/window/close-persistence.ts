import { PendingRequestMap } from "../../../shared/ipc/pending-request-map";
import { nestedErrorText } from "../../../shared/util/nested-error-text";
import type { TimerScheduler } from "../../../shared/util/timer-scheduler";
import { MAIN_QUIT_GRACE_MS } from "../../infra/main-shutdown";

const CLOSE_FLUSH_TIMEOUT_MS = 1_500;
const END_RECORDING_TIMEOUT_MS = 15_000;

export type CloseReason = "close" | "quit" | "restart" | "reload";

export interface CloseAnswer {
  saved: boolean;
  notesUnsaved?: boolean | undefined;
  recording?: "on" | "paused" | undefined;
  working?: number | undefined;
}

export interface CloseLosses {
  notesUnsaved: boolean;
  recording: boolean;
  working: number;
}

export type AskToClose = (reason: CloseReason, losses: CloseLosses) => Promise<boolean>;

interface CloseWindow {
  readonly webContents: {
    readonly id: number;
    send(channel: string, ...args: unknown[]): void;
    reload(): void;
  };
  isDestroyed(): boolean;
  close(): void;
}

interface CloseEvent {
  preventDefault(): void;
}

export class ClosePersistence {
  private readonly answers: PendingRequestMap<string, CloseAnswer>;
  private readonly windowFlushes = new Map<number, Promise<CloseAnswer | null>>();
  private readonly requestedCloses = new Set<CloseWindow>();
  private replayingClose: CloseWindow | null = null;
  private quitPhase: "idle" | "flushing" | "closing" = "idle";
  private startedQuitAt?: number;
  private nextAttempt = 1;
  private asks = true;

  constructor(
    private readonly warn: (message: string) => void,
    private readonly ask: AskToClose,
    private readonly chats: { working(): number; outliveWindow(): boolean },
    scheduler?: TimerScheduler,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.answers = new PendingRequestMap(scheduler);
  }

  acknowledge(senderId: number, attempt: number, answer: CloseAnswer): void {
    this.answers.resolve(`${senderId}:${attempt}`, answer);
  }

  askNothing(): void {
    this.asks = false;
  }

  interceptClose(event: CloseEvent, win: CloseWindow): void {
    if (this.replayingClose === win || this.quitPhase === "closing") return;
    event.preventDefault();
    if (this.quitPhase === "flushing" || this.requestedCloses.has(win)) return;

    this.requestedCloses.add(win);
    void this.settle([win], "close").then((agreed) => {
      this.requestedCloses.delete(win);
      if (!agreed || win.isDestroyed() || this.quitPhase !== "idle") return;
      this.replayingClose = win;
      try {
        win.close();
      } finally {
        this.replayingClose = null;
      }
    });
  }

  interceptQuit(event: CloseEvent, windows: CloseWindow[], quit: () => void): void {
    this.startedQuitAt ??= this.now();
    if (this.quitPhase === "closing") return;
    if (windows.length === 0 && (!this.asks || this.chats.working() === 0)) return;
    event.preventDefault();
    if (this.quitPhase === "flushing") return;

    this.quitPhase = "flushing";
    void this.settle(windows, "quit").then((agreed) => {
      if (!agreed) {
        this.quitPhase = "idle";
        this.startedQuitAt = undefined;
        return;
      }
      this.quitPhase = "closing";
      quit();
    });
  }

  prepareUpdaterClose(windows: CloseWindow[]): Promise<boolean> {
    return this.settle(windows, "restart");
  }

  reload(win: CloseWindow): void {
    void this.settle([win], "reload").then((agreed) => {
      if (agreed && !win.isDestroyed()) win.webContents.reload();
    });
  }

  allowUpdaterClose(): void {
    this.quitPhase = "closing";
  }

  cancelQuit(): void {
    if (this.quitPhase === "closing") {
      this.quitPhase = "idle";
      this.startedQuitAt = undefined;
    }
  }

  remainingQuitMs(): number {
    const elapsed = this.startedQuitAt === undefined ? 0 : this.now() - this.startedQuitAt;
    return Math.max(0, MAIN_QUIT_GRACE_MS - elapsed);
  }

  private async settle(windows: CloseWindow[], reason: CloseReason): Promise<boolean> {
    const answers = await Promise.all(windows.map((win) => this.flushWindow(win)));
    const losses: CloseLosses = {
      notesUnsaved: answers.some((answer) => answer?.notesUnsaved),
      recording: answers.some((answer) => answer?.recording === "on"),
      working:
        reason === "reload" || (reason === "close" && this.chats.outliveWindow())
          ? 0
          : windows.length === 0
            ? this.chats.working()
            : answers.reduce((sum, answer) => sum + (answer?.working ?? 0), 0),
    };
    const loses = losses.notesUnsaved || losses.recording || losses.working > 0;
    if (loses && this.asks && !(await this.ask(reason, losses))) return false;
    const recording = windows.filter((_win, i) => answers[i]?.recording);
    await Promise.all(recording.map((win) => this.request(win, END_RECORDING_TIMEOUT_MS, true)));
    if (this.startedQuitAt !== undefined && (loses || recording.length > 0))
      this.startedQuitAt = this.now();
    return true;
  }

  private flushWindow(win: CloseWindow): Promise<CloseAnswer | null> {
    const senderId = win.webContents.id;
    const current = this.windowFlushes.get(senderId);
    if (current) return current;

    const flush = this.request(win, CLOSE_FLUSH_TIMEOUT_MS).finally(() =>
      this.windowFlushes.delete(senderId),
    );
    this.windowFlushes.set(senderId, flush);
    return flush;
  }

  private request(
    win: CloseWindow,
    timeoutMs: number,
    endRecording = false,
  ): Promise<CloseAnswer | null> {
    const senderId = win.webContents.id;
    const attempt = this.nextAttempt++;
    const key = `${senderId}:${attempt}`;
    const answer = this.answers.register({ key, timeoutMs });
    try {
      win.webContents.send("ipc:event", "window", "prepareClose", {
        attempt,
        ...(endRecording && { endRecording }),
      });
    } catch (error) {
      this.answers.reject(key, new Error(nestedErrorText(error)));
    }
    return answer.then(
      (given) => {
        if (!given.saved) this.warn(`Save failed before closing window ${senderId}`);
        return given;
      },
      (error: unknown) => {
        this.warn(`Save did not complete for window ${senderId}: ${String(error)}`);
        return null;
      },
    );
  }
}
