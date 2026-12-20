import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Session, WebContents, WebFrameMain } from "electron";
import { framesFileOf, type RecordEnding } from "../../../shared/browser/recording";
import { createLogger } from "../../../shared/log/main";

import { writeWebmDuration } from "./webm-duration";

const logger = createLogger("browser-recordings");

export interface RecordingResult {
  readonly file: string;
  readonly frames: string | null;
  readonly seconds: number;
  readonly bytes: number;
  readonly audio: boolean;
  readonly ended: RecordEnding;
}

export interface RecordingPages {
  contents(tabId: string): WebContents | null;
  holdForCapture(tabId: string): boolean;
  releaseFromCapture(tabId: string): void;
  appSession(): Session | null;
}

interface LiveRecording {
  readonly id: string;
  readonly tabId: string;
  readonly file: string;
  readonly audio: boolean;
  readonly out: fs.WriteStream;
  readonly finished: Promise<RecordingResult>;
  settle(result: RecordingResult): void;
  bytes: number;
  failed: boolean;
}

export class RecordingRefused extends Error {}

const CLOSED_GRACE_MS = 3000;

function closed(out: fs.WriteStream): Promise<void> {
  return new Promise((resolve) => out.end(() => resolve()));
}

export class BrowserRecordings {
  private readonly live = new Map<string, LiveRecording>();
  private readonly done = new Map<string, RecordingResult>();
  private waiting: { frame: WebFrameMain; audio: boolean } | null = null;
  private readonly sessions = new WeakSet<Session>();

  constructor(
    private readonly pages: () => RecordingPages | null,
    private readonly newId: () => string = randomUUID,
  ) {}

  private captureThrough(session: Session): void {
    if (this.sessions.has(session)) return;
    this.sessions.add(session);
    session.setDisplayMediaRequestHandler((_request, callback) => {
      const target = this.takeTarget();
      if (!target || target.frame.isDestroyed()) {
        logger.warn("a screen capture nobody asked the app for was refused");
        callback({});
        return;
      }
      callback({ video: target.frame, ...(target.audio ? { audio: target.frame } : {}) });
    });
  }

  private ofTab(tabId: string): LiveRecording | undefined {
    return [...this.live.values()].find((recording) => recording.tabId === tabId);
  }

  recording(tabId: string): string | null {
    return this.ofTab(tabId)?.id ?? null;
  }

  begin(tabId: string, file: string, audio: boolean): string {
    const pages = this.pages();
    const contents = pages?.contents(tabId);
    if (!pages || !contents || contents.isDestroyed()) {
      throw new RecordingRefused("that browser tab has no page loaded");
    }
    if (this.ofTab(tabId)) {
      throw new RecordingRefused(
        'that browser tab is being recorded already; "nexus browser record stop" ends it',
      );
    }
    const session = pages.appSession();
    if (!session) throw new RecordingRefused("the app has no window to record with");
    this.captureThrough(session);
    if (!pages.holdForCapture(tabId)) {
      throw new RecordingRefused(
        "that browser tab is not shown, so it draws nothing to record: show it, or record a headless tab",
      );
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const id = this.newId();
    let settle: (result: RecordingResult) => void = () => {};
    const finished = new Promise<RecordingResult>((resolve) => {
      settle = resolve;
    });
    const recording: LiveRecording = {
      id,
      tabId,
      file,
      audio,
      out: fs.createWriteStream(file),
      finished,
      settle,
      bytes: 0,
      failed: false,
    };
    recording.out.on("error", (error) => {
      recording.failed = true;
      logger.warn(`a browser recording was not written: ${String(error)}`);
    });
    this.live.set(id, recording);
    this.done.delete(tabId);
    this.waiting = { frame: contents.mainFrame, audio };
    contents.once("destroyed", () => {
      setTimeout(() => {
        if (this.live.get(id) === recording) void this.finish(id, 0, "closed");
      }, CLOSED_GRACE_MS);
    });
    logger.info(`recording a browser tab ${tabId} to ${file}`);
    return id;
  }

  takeTarget(): { frame: WebFrameMain; audio: boolean } | null {
    const waiting = this.waiting;
    this.waiting = null;
    return waiting;
  }

  append(id: string, bytes: Uint8Array): Promise<void> {
    const recording = this.live.get(id);
    if (!recording) return Promise.resolve();
    recording.bytes += bytes.byteLength;
    return new Promise((resolve) => {
      recording.out.write(bytes, () => resolve());
    });
  }

  async cancel(id: string): Promise<void> {
    const recording = this.live.get(id);
    if (!recording) return;
    this.live.delete(id);
    this.waiting = null;
    this.pages()?.releaseFromCapture(recording.tabId);
    await closed(recording.out);
    fs.rmSync(recording.file, { force: true });
  }

  async finish(
    id: string,
    seconds: number,
    ended: RecordEnding,
    frames?: Uint8Array,
  ): Promise<RecordingResult | null> {
    const recording = this.live.get(id);
    if (!recording) return null;
    this.live.delete(id);
    this.pages()?.releaseFromCapture(recording.tabId);
    await closed(recording.out);
    await writeWebmDuration(recording.file, seconds).catch((error: unknown) => {
      fs.rmSync(`${recording.file}.part`, { force: true });
      logger.warn(`a browser recording's length was not written: ${String(error)}`);
    });
    let framesFile: string | null = null;
    if (frames && frames.byteLength > 0) {
      framesFile = framesFileOf(recording.file);
      try {
        fs.writeFileSync(framesFile, frames);
      } catch (error) {
        framesFile = null;
        logger.warn(`a browser recording's frames were not written: ${String(error)}`);
      }
    }
    const result: RecordingResult = {
      file: recording.file,
      frames: framesFile,
      seconds,
      bytes: recording.bytes,
      audio: recording.audio,
      ended: recording.failed ? "failed" : ended,
    };
    this.done.set(recording.tabId, result);
    recording.settle(result);
    logger.info(
      `a browser recording of ${recording.tabId} ended (${result.ended}, ${seconds.toFixed(1)} s, ${result.bytes} bytes)`,
    );
    return result;
  }

  finished(tabId: string): Promise<RecordingResult> | null {
    return this.ofTab(tabId)?.finished ?? null;
  }

  takeResult(tabId: string): RecordingResult | null {
    const result = this.done.get(tabId) ?? null;
    this.done.delete(tabId);
    return result;
  }
}

let shared: BrowserRecordings | null = null;

export function setBrowserRecordings(recordings: BrowserRecordings | null): void {
  shared = recordings;
}

export function browserRecordings(): BrowserRecordings | null {
  return shared;
}
