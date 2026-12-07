import i18next from "i18next";
import { takeFile } from "../../../shared/notes/transcript";
import { showToast } from "../../components/ui/toast";
import { reportError } from "../recent-errors/report";
import { endTake, finishRecording, startTake } from "./recorder";
import {
  closeDroppedTake,
  recordAudio,
  releaseMicrophone,
  tellReconnecting,
  tellTakeFailure,
} from "./recorder-media";
import {
  type Active,
  DROPPED_TAKE_MAX_MS,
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

const t = (key: string, options?: Record<string, unknown>) =>
  i18next.t(`notes:recorder.${key}`, options ?? {});

export async function dropped(a: Active): Promise<void> {
  a.sessionId = null;
  clearTimeout(a.endTimer);
  a.capture?.stop();
  a.capture = null;
  clearInterval(a.levelTimer);
  const r: Reconnect = {
    since: Date.now(),
    failures: 0,
    attempting: false,
    told: false,
    ending: null,
  };
  a.reconnect = r;
  r.splitTimer = setTimeout(() => splitDroppedTake(a, r), DROPPED_TAKE_MAX_MS);
  set({ partial: null, level: 0, reconnecting: true });
  if (a.voices) {
    await a.voices.settled();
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
    reportError(
      "voice",
      ["note", "reconnected"],
      undefined,
      `after ${r.failures} failed attempts in ${Math.round((Date.now() - r.since) / 1000)} s`,
    );
    if (r.told) showToast({ kind: "info", message: t("reconnect.back") });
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
    tellTakeFailure(failure);
    await settleDropped(a, "stop", failure === "signed-out");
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

export function endReconnect(a: Active, r: Reconnect, ending: "pause" | "stop"): void {
  r.ending = ending;
  clearTimeout(r.timer);
  clearTimeout(r.splitTimer);
  if (r.attempting) set({ phase: ending === "pause" ? "pausing" : "stopping" });
  else void settleDropped(a, ending);
}

export async function settleDropped(
  a: Active,
  ending: "pause" | "stop",
  signedOut = false,
): Promise<void> {
  clearTimeout(a.reconnect?.timer);
  clearTimeout(a.reconnect?.splitTimer);
  a.reconnect = null;
  const baseMs = closeDroppedTake(a, Date.now());
  releaseMicrophone(a);
  set({
    phase: ending === "pause" ? "pausing" : "stopping",
    reconnecting: false,
    baseMs,
    takeSince: null,
    partial: null,
    level: 0,
  });
  await a.mediaDone;
  await a.writes;
  a.media = null;
  if (live.active !== a) return;
  if (ending === "pause") {
    set({ phase: "paused" });
    await flushTranscript(a.workspaceId, a.noteId, true);
    return;
  }
  await finishRecording(a, !signedOut);
}
