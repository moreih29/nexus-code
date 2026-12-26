import { showToast } from "../../components/ui/toast";
import { ipcCallResult } from "../../ipc/client";
import { CaptureError, openMicrophone } from "../voice/capture";
import { alertRecording, message, releaseMicrophone } from "./recorder-media";
import { splitDroppedTake } from "./recorder-reconnect";
import { type Active, live, set, type TakeFailure } from "./recorder-state";

export const SILENT_AFTER_MS = 15_000;
const LEVEL_EVERY_MS = 100;
const RESTART_AUDIO_EVERY_MS = 60_000;

export async function acquireMicrophone(a: Active): Promise<TakeFailure | null> {
  if (a.stream) return null;
  const access = await ipcCallResult("remote", "voiceMicrophone", undefined).catch(() => null);
  if (live.active !== a) return "gone";
  if (!access) return "failed";
  if (!access.ok || access.value === "denied") return "denied";
  try {
    const stream = await openAvailable(a);
    if (live.active !== a) {
      for (const track of stream.getTracks()) track.stop();
      return "gone";
    }
    a.stream = stream;
    for (const track of stream.getTracks()) track.onended = () => loseMicrophone(a, stream);
    if (a.reconnect) splitDroppedTake(a, a.reconnect);
    return null;
  } catch (error) {
    if (live.active !== a) return "gone";
    return error instanceof CaptureError ? error.reason : "failed";
  }
}

async function openAvailable(a: Active): Promise<MediaStream> {
  try {
    return await openMicrophone(a.deviceId);
  } catch (error) {
    const gone = error instanceof CaptureError && error.reason === "no-microphone";
    if (!gone || !a.deviceId || a.take < 0) throw error;
    return openMicrophone();
  }
}

function loseMicrophone(a: Active, stream: MediaStream): void {
  if (live.active !== a || a.stream !== stream) return;
  a.capture?.stop();
  a.capture = null;
  clearInterval(a.levelTimer);
  releaseMicrophone(a);
  a.microphoneLost = true;
  startOver(a);
}

function startOver(a: Active): void {
  if (a.sessionId && !a.reconnect) void ipcCallResult("remote", "voiceCancel", { id: a.sessionId });
}

export function restartAudio(a: Active, media: MediaRecorder): void {
  if (live.active !== a || a.media !== media || !a.stream || a.ending) return;
  const now = Date.now();
  if (a.audioRestartedAt !== undefined && now - a.audioRestartedAt < RESTART_AUDIO_EVERY_MS) {
    const failed = message("failure.audioStopped");
    showToast({ kind: "error", message: failed });
    alertRecording("problem", failed);
    return;
  }
  a.audioRestartedAt = now;
  if (a.reconnect) splitDroppedTake(a, a.reconnect);
  else startOver(a);
}

export function watchLevel(a: Active): void {
  clearInterval(a.levelTimer);
  let soundAt = Date.now();
  let told = false;
  a.levelTimer = setInterval(() => {
    if (live.active !== a || !a.capture) return;
    const now = Date.now();
    const level = a.capture.level();
    set({ level });
    if (level > 0 && now - (a.frameAt ?? 0) < 1000) {
      soundAt = now;
      told = false;
    } else if (!told && now - soundAt >= SILENT_AFTER_MS) {
      told = true;
      const silent = message("silent");
      showToast({ kind: "warning", message: silent });
      alertRecording("problem", silent);
    }
  }, LEVEL_EVERY_MS);
}
