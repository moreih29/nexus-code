import i18next from "i18next";
import type { TranscriptLine } from "../../../shared/notes/transcript";
import { VOICE_NAME_LINE_MS } from "../../../shared/notes/voice-names";
import { VOICE_CLOSE_SIGNED_OUT, type VoiceEvent } from "../../../shared/remote/voice";
import { showToast } from "../../components/ui/toast";
import { tellFailure } from "../voice/dictation";
import { endTake, finishTake } from "./recorder";
import { releaseMicrophone } from "./recorder-media";
import { dropped } from "./recorder-reconnect";
import {
  keysOf,
  live,
  recordingOf,
  refreshLiveNames,
  regrouped,
  set,
  setTake,
  update,
  useRecorderStore,
  voiceOfLabel,
} from "./recorder-state";
import { clearVoiceSuggestions } from "./voice-memory";

const t = (key: string, options?: Record<string, unknown>) =>
  i18next.t(`notes:recorder.${key}`, options ?? {});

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
  switch (event.t) {
    case "partial": {
      const text = event.text.trim();
      set({ partial: text ? { speaker: voiceOfLabel(a, event.speaker ?? "1"), text } : null });
      return;
    }
    case "final": {
      const text = event.text.trim();
      set({ partial: null });
      if (!text) return;
      const now = a.takeLengthMs ?? Date.now() - a.takeSince;
      const label = event.speaker ?? "1";
      const startMs = event.startMs ?? Math.max(0, now - 2000);
      const endMs = event.endMs ?? now;
      const line: TranscriptLine = {
        speaker: voiceOfLabel(a, label, { at: a.offsetMs + startMs, ms: endMs - startMs }),
        startMs: a.offsetMs + startMs,
        endMs: a.offsetMs + endMs,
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
      return;
    }
    case "limit":
      if (event.reason === "quota") showToast({ kind: "info", message: t("limit.quota") });
      endTake(event.reason === "session" ? "chain" : "stop");
      return;
    case "error":
      if (event.transcribeToken) {
        const token = event.transcribeToken;
        setTake((tk) => ({ ...tk, token }));
      }
      if (event.code === "unauthorized") tellFailure("signed-out", "note");
      else showToast({ kind: "error", message: t("failure.recognition") });
      return;
    case "done":
      setTake((tk) => ({
        ...tk,
        seconds: Math.max(tk.seconds, event.seconds),
        ...(event.transcribeToken ? { token: event.transcribeToken } : {}),
      }));
      return;
    case "ready":
      return;
    case "closed": {
      const signedOut = event.code === VOICE_CLOSE_SIGNED_OUT;
      if (!signedOut && !a.ending) {
        void dropped(a);
        return;
      }
      if (signedOut) tellFailure("signed-out", "note");
      void finishTake(a, signedOut);
      return;
    }
  }
}
