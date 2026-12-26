import i18next from "i18next";
import { dismissToast, showToast, type ToastKind } from "../../components/ui/toast";
import { ipcCallResult } from "../../ipc/client";
import { tellFailure } from "../voice/dictation";
import { notesApi } from "./api";
import { restartAudio } from "./recorder-microphone";
import {
  type Active,
  AUDIO_BITS_PER_SECOND,
  AUDIO_SLICE_MS,
  type Ending,
  live,
  set,
  setTake,
  type TakeFailure,
} from "./recorder-state";

const WRITE_RETRIES = 3;
const WRITE_RETRY_MS = 500;
const ENDED_FOR_MS = 60_000;

const t = (key: string, options?: Record<string, unknown>) =>
  i18next.t(`notes:recorder.${key}`, options ?? {});

export const message = t;

export function alertRecording(kind: "paused" | "stopped" | "problem", body: string): void {
  void ipcCallResult("notes", "recordingAlert", { title: t(`alert.${kind}`), body });
}

const ENDED_TEXT: Partial<Record<TakeFailure, string>> = {
  "signed-out": "ended.signed-out",
  quota: "limit.quota",
  "no-microphone": "ended.no-microphone",
  dropped: "failure.dropped",
};

export function tellEnded(failure: Exclude<TakeFailure, "gone">, ending: Ending): void {
  const key = ENDED_TEXT[failure];
  const text = key ? t(key) : i18next.t(`common:voice.failure.${failure}`);
  tellInterrupted("error", ending === "pause" ? "paused" : "stopped", text);
}

let interruption: number | null = null;

export function tellInterrupted(kind: ToastKind, state: "paused" | "stopped", text: string): void {
  forgetInterruption();
  interruption = showToast({ kind, durationMs: ENDED_FOR_MS, message: text });
  alertRecording(state, text);
}

export function forgetInterruption(): void {
  if (interruption !== null) dismissToast(interruption);
  interruption = null;
}

export function tellTakeFailure(failure: Exclude<TakeFailure, "gone">): void {
  if (failure === "dropped") showToast({ kind: "error", message: t("failure.dropped") });
  else tellFailure(failure, "note");
}

export function tellReconnecting(): void {
  const message = t("reconnect.slow");
  showToast({ kind: "error", message });
  void ipcCallResult("notes", "recordingAlert", { title: t("reconnect.title"), body: message });
}

export function closeDroppedTake(a: Active, now: number): number {
  const elapsed = Math.max(0, now - a.takeSince);
  a.takeLengthMs = elapsed;
  setTake((tk) => ({ ...tk, seconds: Math.max(tk.seconds, elapsed / 1000) }));
  if (a.media && a.media.state !== "inactive") a.media.stop();
  return a.offsetMs + elapsed;
}

export function recordAudio(a: Active, stream: MediaStream, file: string): MediaRecorder | null {
  const type = "audio/webm;codecs=opus";
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported(type)) {
    set({ audioStatus: "failed" });
    return null;
  }
  const media = new MediaRecorder(stream, {
    mimeType: type,
    audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
  });
  const { workspaceId, noteId } = a;
  const unwritten: Blob[] = [];
  let failed = false;
  const write = async () => {
    try {
      for (let piece = unwritten[0]; piece; piece = unwritten[0]) {
        const audio = new Uint8Array(await piece.arrayBuffer());
        await notesApi.appendAudio(workspaceId, noteId, file, audio);
        unwritten.shift();
        a.audioSaved = true;
      }
      failed = false;
      if (live.active === a) set({ audioStatus: "saved" });
    } catch (error) {
      if (live.active === a) set({ audioStatus: "failed" });
      console.warn("[notes] recording not written", error);
      if (!failed) showToast({ kind: "error", message: t("failure.write") });
      failed = true;
    }
  };
  media.ondataavailable = (e) => {
    if (!e.data.size) return;
    unwritten.push(e.data);
    a.writes = a.writes.then(write);
  };
  a.mediaDone = new Promise((resolve) => {
    media.onstop = () => {
      a.writes = a.writes.then(async () => {
        for (let i = 0; i < WRITE_RETRIES && unwritten.length && live.active === a; i++) {
          await new Promise((next) => setTimeout(next, WRITE_RETRY_MS));
          await write();
        }
      });
      resolve();
    };
    media.onerror = () => {
      if (live.active === a) set({ audioStatus: "failed" });
      resolve();
      restartAudio(a, media);
    };
  });
  media.start(AUDIO_SLICE_MS);
  return media;
}

export function endTakeAudio(a: Active, ending: Ending, at = Date.now()): void {
  a.ending = ending;
  const elapsed = Math.max(0, at - a.takeSince);
  a.takeLengthMs = elapsed;
  stopCapture(a);
  releaseMicrophone(a);
  setTake((tk) => ({ ...tk, seconds: Math.max(tk.seconds, elapsed / 1000) }));
  set({
    phase: ending === "pause" ? "pausing" : "stopping",
    baseMs: a.offsetMs + elapsed,
    takeSince: null,
    level: 0,
  });
}

export function stopCapture(a: Active): void {
  a.capture?.stop();
  a.capture = null;
  clearInterval(a.levelTimer);
  if (a.media && a.media.state !== "inactive") a.media.stop();
}

export function releaseMicrophone(a: Active): void {
  for (const track of a.stream?.getTracks() ?? []) track.stop();
  a.stream = null;
}
