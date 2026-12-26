import i18next from "i18next";
import { takeFile } from "../../../shared/notes/transcript";
import { showToast } from "../../components/ui/toast";
import { reportError } from "../recent-errors/report";
import { endSession, endTake, finishRecording, isClosing, startTake } from "./recorder";
import { keepUnfinished } from "./recorder-events";
import { lostFrames } from "./recorder-frames";
import { sendLast } from "./recorder-last";
import {
  closeDroppedTake,
  endTakeAudio,
  recordAudio,
  releaseMicrophone,
  tellEnded,
  tellReconnecting,
} from "./recorder-media";
import {
  type Active,
  DROPPED_TAKE_MAX_MS,
  type Ending,
  live,
  RECONNECT_TELL_MS,
  RETRIED_FAILURES,
  type Reconnect,
  reconnectDelayMs,
  recordingOf,
  regrouped,
  set,
  update,
} from "./recorder-state";
import { flushTranscript } from "./transcripts";
import { clearVoiceSuggestions } from "./voice-memory";

const VOICES_SETTLE_MS = 3000;

const t = (key: string, options?: Record<string, unknown>) =>
  i18next.t(`notes:recorder.${key}`, options ?? {});

function startReconnect(a: Active, planned: boolean, frames: Uint8Array[] = []): Reconnect {
  const r: Reconnect = {
    frames,
    since: Date.now(),
    failures: 0,
    attempting: false,
    told: false,
    planned,
    ending: null,
  };
  a.reconnect = r;
  r.splitTimer = setTimeout(() => splitDroppedTake(a, r), DROPPED_TAKE_MAX_MS);
  return r;
}

export function handOver(a: Active): void {
  if (!a.sessionId || a.ending || a.reconnect) return;
  startReconnect(a, true);
  endSession(a, a.sessionId);
}

export async function dropped(a: Active, lostMs?: number): Promise<void> {
  keepUnfinished(a);
  a.sessionId = null;
  clearTimeout(a.endTimer);
  clearInterval(a.levelTimer);
  const r =
    a.reconnect ?? startReconnect(a, false, lostFrames(a.sent, lostMs, a.heardAt, Date.now()));
  set({ spoken: [], level: 0, reconnecting: true });
  if (a.voices) {
    await a.voices.settled(VOICES_SETTLE_MS);
    if (live.active !== a || a.reconnect !== r) return;
    if (regrouped(a, a.voices.regroup(recordingOf(a)?.speakers ?? {}, true)))
      clearVoiceSuggestions(a);
  }
  await reconnect(a, r);
}

export async function reconnect(a: Active, r: Reconnect): Promise<void> {
  if (live.active !== a || a.reconnect !== r || r.ending) return;
  r.attempting = true;
  const failure = await startTake(a);
  r.attempting = false;
  if (live.active !== a || a.reconnect !== r) return;
  if (!failure) {
    a.reconnect = null;
    clearTimeout(r.splitTimer);
    if (!r.planned || r.failures > 0) {
      reportError(
        "voice",
        ["note", "reconnected"],
        undefined,
        `after ${r.failures} failed attempts in ${Math.round((Date.now() - r.since) / 1000)} s`,
      );
    }
    if (a.microphoneLost) showToast({ kind: "info", message: t("microphoneChanged") });
    else if (r.told) showToast({ kind: "info", message: t("reconnect.back") });
    a.microphoneLost = false;
    if (r.ending) endTake(r.ending);
    return;
  }
  if (failure === "gone") return;
  reportError("voice", ["note", "reconnect", failure]);
  if (r.ending) {
    await settleDropped(a, r.ending);
    return;
  }
  if (!RETRIED_FAILURES.has(failure)) {
    const ending = failure === "no-microphone" ? "pause" : "stop";
    tellEnded(failure, ending);
    await settleDropped(a, ending);
    return;
  }
  r.failures += 1;
  if (!r.told && Date.now() - r.since >= RECONNECT_TELL_MS) {
    r.told = true;
    tellReconnecting();
  }
  r.timer = setTimeout(() => void reconnect(a, r), reconnectDelayMs(r.failures));
}

export function splitDroppedTake(a: Active, r: Reconnect): void {
  if (live.active !== a || a.reconnect !== r || r.ending) return;
  const now = Date.now();
  const at = closeDroppedTake(a, now);
  a.take += 1;
  a.offsetMs = at;
  a.takeSince = now;
  a.takeLengthMs = null;
  const file = takeFile(a.recordingId, a.take);
  a.media = a.stream ? recordAudio(a, a.stream, file) : null;
  update((rec) => ({
    ...rec,
    takes: [...rec.takes, { file, offsetMs: at, seconds: 0, pass: "none" }],
  }));
  set({ baseMs: at, takeSince: now });
}

export function endReconnect(a: Active, r: Reconnect, ending: Ending, at?: number): void {
  r.ending = ending;
  clearTimeout(r.timer);
  clearTimeout(r.splitTimer);
  if (a.sessionId && !r.attempting) {
    a.reconnect = null;
    a.lastFrames = at === undefined ? r.frames : [];
    endTakeAudio(a, ending, at);
    return;
  }
  if (r.attempting) set({ phase: ending === "pause" ? "pausing" : "stopping" });
  else void settleDropped(a, ending, at, at === undefined ? r.frames : []);
}

export async function settleDropped(
  a: Active,
  ending: Ending,
  at = Date.now(),
  frames: Uint8Array[] = [],
): Promise<void> {
  clearTimeout(a.reconnect?.timer);
  clearTimeout(a.reconnect?.splitTimer);
  a.reconnect = null;
  a.microphoneLost = false;
  a.capture?.stop();
  a.capture = null;
  const baseMs = closeDroppedTake(a, at);
  releaseMicrophone(a);
  set({
    phase: ending === "pause" ? "pausing" : "stopping",
    reconnecting: false,
    baseMs,
    takeSince: null,
    spoken: [],
    level: 0,
  });
  await a.mediaDone;
  await a.writes;
  a.media = null;
  if (live.active !== a) return;
  a.lastFrames = frames;
  if (!isClosing() && (await sendLast(a, ending))) return;
  if (live.active !== a) return;
  if (ending === "pause") {
    set({ phase: "paused" });
    await flushTranscript(a.workspaceId, a.noteId, true);
    return;
  }
  await finishRecording(a);
}
