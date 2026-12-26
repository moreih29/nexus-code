import { ipcCallResult } from "../../ipc/client";
import { MAX_BUFFERED_FRAMES } from "../voice/pcm";
import type { Active, SentFrame } from "./recorder-state";

const HEARD_LAG_MS = 500;

export function keepFrame<T>(frames: T[], frame: T): void {
  frames.push(frame);
  if (frames.length > MAX_BUFFERED_FRAMES) frames.shift();
}

export function sendFrames(
  a: Active,
  id: string,
  frames: readonly Uint8Array[],
  sampleRate: number,
): void {
  let ms = 0;
  for (const audio of frames) {
    if (a.voices) {
      const pcm = new Int16Array(audio.buffer, audio.byteOffset, audio.byteLength / 2);
      a.voices.hear(Float32Array.from(pcm, (x) => x / 32768));
    }
    void ipcCallResult("remote", "voiceAudio", { id, audio });
    ms += (audio.byteLength * 500) / sampleRate;
  }
  a.replayMs = Math.min(a.offsetMs, Math.round(ms));
}

export function lostFrames(
  sent: readonly SentFrame[],
  lostMs: number | undefined,
  heardAt: number,
  now: number,
): Uint8Array[] {
  if (lostMs === undefined) return [];
  const from = Math.max(now - lostMs, heardAt - HEARD_LAG_MS);
  return sent.filter((frame) => frame.at > from).map((frame) => frame.audio);
}
