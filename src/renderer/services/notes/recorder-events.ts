import i18next from "i18next";
import type { TranscriptLine } from "../../../shared/notes/transcript";
import { VOICE_NAME_LINE_MS } from "../../../shared/notes/voice-names";
import { VOICE_CLOSE_SIGNED_OUT, type VoiceEvent } from "../../../shared/remote/voice";
import { showToast } from "../../components/ui/toast";
import {
  everyPart,
  type HeardPart,
  hear,
  NOTHING_HEARD,
  settle,
  WAITING_MS,
  withoutStale,
} from "./heard";
import { finishTake, stopRecording } from "./recorder";
import { releaseMicrophone, tellEnded } from "./recorder-media";
import { dropped, handOver } from "./recorder-reconnect";
import {
  type Active,
  keysOf,
  live,
  recordingOf,
  refreshLiveNames,
  regrouped,
  setHeard,
  setTake,
  update,
  useRecorderStore,
  voiceOfLabel,
} from "./recorder-state";
import { clearVoiceSuggestions } from "./voice-memory";

const t = (key: string, options?: Record<string, unknown>) =>
  i18next.t(`notes:recorder.${key}`, options ?? {});

function takePosition(a: Active): number {
  return a.replayMs + (a.takeLengthMs ?? Date.now() - a.takeSince);
}

interface HeardText {
  text: string;
  speaker?: string;
  startMs?: number;
  endMs?: number;
}

function addLine(a: Active, heard: HeardText): void {
  const text = heard.text.trim();
  if (!text) return;
  const offset = a.offsetMs - a.replayMs;
  const now = takePosition(a);
  const label = heard.speaker ?? "1";
  const startMs = heard.startMs ?? Math.max(0, now - 2000);
  const endMs = heard.endMs ?? now;
  const line: TranscriptLine = {
    speaker: voiceOfLabel(a, label, { at: offset + startMs, ms: endMs - startMs }),
    startMs: offset + startMs,
    endMs: offset + endMs,
    text,
  };
  update((r) => ({ ...r, lines: [...r.lines, line] }));
  const voices = a.voices;
  if (voices) {
    useRecorderStore.setState((s) => ({ undecided: [...s.undecided, line.startMs] }));
    const decided = () => {
      if (live.active !== a) return;
      useRecorderStore.setState((s) => ({
        undecided: s.undecided.filter((at) => at !== line.startMs),
      }));
    };
    void voices
      .lineHeard(
        { at: line.startMs, endAt: line.endMs, startMs, endMs, label },
        () => keysOf(a),
        () => recordingOf(a)?.speakers ?? {},
      )
      .then(({ key, regrouped: keys }) => {
        const reassigned = keys ? regrouped(a, keys) : false;
        regrouped(a, new Map([[line.startMs, key]]));
        decided();
        if (live.active !== a) return;
        if (reassigned) clearVoiceSuggestions(a);
        if (reassigned || line.endMs - line.startMs >= VOICE_NAME_LINE_MS) {
          refreshLiveNames(a, line.endMs, reassigned);
        }
      })
      .catch(decided);
  }
}

function dropStale(a: Active): void {
  if (live.active !== a || a.ending) return;
  const heard = withoutStale(a.heard, Date.now());
  if (heard !== a.heard) setHeard(a, heard);
}

export function keepUnfinished(a: Active): void {
  const parts = everyPart(a.heard);
  setHeard(a, NOTHING_HEARD);
  const settledMs = (recordingOf(a)?.lines.at(-1)?.endMs ?? 0) - (a.offsetMs - a.replayMs);
  const startOf = (part: HeardPart) => Math.max(part.startMs, settledMs);
  for (const [i, part] of parts.entries()) {
    const next = parts[i + 1];
    addLine(a, {
      text: part.text,
      startMs: startOf(part),
      endMs: next && startOf(next),
      speaker: part.label,
    });
  }
}

export function onEvent({ id, event }: VoiceEvent): void {
  const a = live.active;
  if (!a) return;
  if (a.sessionId !== id) {
    const starting = a.startingVoice;
    if (event.t === "closed" && starting && (!starting.id || starting.id === id)) {
      starting.closed.set(id, event.code);
      if (starting.id === id && !a.reconnect) releaseMicrophone(a);
    }
    return;
  }
  if ((event.t === "partial" || event.t === "final") && event.text.trim()) a.heardAt = Date.now();
  switch (event.t) {
    case "partial": {
      const before = a.heard.waiting.length;
      const said = {
        text: event.text.trim(),
        label: event.speaker,
        speaker: voiceOfLabel(a, event.speaker ?? "1"),
        startMs: Math.max(0, takePosition(a) - 2000),
      };
      setHeard(a, hear(a.heard, said, Date.now()));
      if (a.heard.waiting.length > before) setTimeout(() => dropStale(a), WAITING_MS);
      return;
    }
    case "final": {
      setHeard(a, settle(a.heard, event.text));
      addLine(a, event);
      return;
    }
    case "limit":
      if (event.reason === "quota") tellEnded("quota", "stop");
      if (event.reason === "session") handOver(a);
      else stopRecording();
      return;
    case "error":
      if (event.code !== "unauthorized")
        showToast({ kind: "error", message: t("failure.recognition") });
      return;
    case "done":
      setHeard(a, NOTHING_HEARD);
      setTake((tk) => ({
        ...tk,
        seconds: Math.max(tk.seconds, event.seconds - a.replayMs / 1000),
      }));
      return;
    case "ready":
      return;
    case "closed": {
      const signedOut = event.code === VOICE_CLOSE_SIGNED_OUT;
      if (!signedOut && !a.ending) {
        void dropped(a, event.lostMs);
        return;
      }
      if (signedOut) tellEnded("signed-out", "stop");
      void finishTake(a, signedOut);
      return;
    }
  }
}
