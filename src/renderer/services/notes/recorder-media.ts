import i18next from "i18next";
import { showToast } from "../../components/ui/toast";
import { ipcCallResult } from "../../ipc/client";
import { tellFailure } from "../voice/dictation";
import { notesApi } from "./api";

import {
  type Active,
  AUDIO_BITS_PER_SECOND,
  AUDIO_SLICE_MS,
  type Ending,
  live,
  set,
  setTake,
  type TakeFailure,
  useRecorderStore,
} from "./recorder-state";

const t = (key: string, options?: Record<string, unknown>) =>
  i18next.t(`notes:recorder.${key}`, options ?? {});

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
  let failed = false;
  media.ondataavailable = (e) => {
    if (!e.data.size) return;
    const piece = e.data;
    a.writes = a.writes.then(async () => {
      try {
        await notesApi.appendAudio(
          workspaceId,
          noteId,
          file,
          new Uint8Array(await piece.arrayBuffer()),
        );
        a.audioSaved = true;
        if (live.active === a && useRecorderStore.getState().audioStatus !== "failed")
          set({ audioStatus: "saved" });
      } catch (error) {
        if (live.active === a) set({ audioStatus: "failed" });
        console.warn("[notes] recording not written", error);
        if (!failed) showToast({ kind: "error", message: t("failure.write") });
        failed = true;
      }
    });
  };
  a.mediaDone = new Promise((resolve) => {
    media.onstop = () => resolve();
    media.onerror = () => {
      if (live.active === a) set({ audioStatus: "failed" });
      resolve();
    };
  });
  media.start(AUDIO_SLICE_MS);
  return media;
}

export function endTakeAudio(a: Active, ending: Ending): void {
  a.ending = ending;
  const elapsed = Math.max(0, Date.now() - a.takeSince);
  a.takeLengthMs = elapsed;
  stopCapture(a);
  if (ending !== "chain") releaseMicrophone(a);
  setTake((tk) => ({ ...tk, seconds: Math.max(tk.seconds, elapsed / 1000) }));
  set({
    phase: ending === "chain" ? "starting" : ending === "pause" ? "pausing" : "stopping",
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
