import { ipcCallResult } from "../../ipc/client";
import { endSession } from "./recorder";
import { sendFrames } from "./recorder-frames";
import { openVoice } from "./recorder-session";
import { type Active, type Ending, live } from "./recorder-state";

export async function sendLast(a: Active, ending: Ending): Promise<boolean> {
  const frames = a.lastFrames;
  a.lastFrames = undefined;
  if (!frames?.length) return false;
  const voice = await openVoice(a);
  a.startingVoice = null;
  if (live.active !== a) return true;
  if (typeof voice === "string" || voice.failure()) return false;
  if (voice.sampleRate !== a.captureRate) {
    void ipcCallResult("remote", "voiceCancel", { id: voice.id });
    return false;
  }
  a.sessionId = voice.id;
  a.ending = ending;
  a.offsetMs += a.takeLengthMs ?? 0;
  a.takeLengthMs = 0;
  a.sentLast = true;
  a.voices?.startTake();
  sendFrames(a, voice.id, frames, voice.sampleRate);
  endSession(a, voice.id);
  return true;
}
