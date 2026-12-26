import { Bookmark, Loader2, Mic, Pause, Square } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import { peopleIn } from "../../../shared/notes/transcript";
import { clockOf } from "../../../shared/notes/transcript-edits";
import {
  markRecording,
  pauseRecording,
  recorderElapsedMs,
  recordsNote,
  resumeRecording,
  startRecording,
  stopRecording,
  useRecorderStore,
} from "../../services/notes/recorder";
import { transcriptKey, useTranscriptsStore } from "../../services/notes/transcripts";
import { useVoicePrintAvailable } from "../../services/notes/voice-print";
import { useVoiceAvailability, voiceLanguage } from "../../services/voice/availability";
import { tellFailure } from "../../services/voice/dictation";
import { useNoteSummarySettings } from "../../state/stores/note-summary";
import { type MeetingOptions, RecordingOptions } from "./after-recording";
import { RecordWave } from "./record-wave";

const BUTTON =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-(--radius-control) border border-border px-2.5 text-app-ui-sm text-foreground hover:bg-[var(--state-hover-bg)] disabled:pointer-events-none disabled:opacity-50";
const ICON_BUTTON =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-(--radius-control) text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground";

function useElapsed(): number {
  const state = useRecorderStore();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!state.takeSince) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [state.takeSince]);
  return recorderElapsedMs(state, Math.max(now, state.takeSince ?? 0));
}

export function RecordControls({
  workspaceId,
  noteId,
  onStart,
}: {
  workspaceId: string;
  noteId: string;
  onStart: () => void;
}) {
  const { t } = useTranslation("notes");
  const phase = useRecorderStore((s) => s.phase);
  const here = useRecorderStore((s) => recordsNote(s, workspaceId, noteId));
  const reconnecting = useRecorderStore((s) => s.reconnecting);
  const availability = useVoiceAvailability();
  const voicePrint = useVoicePrintAvailable();
  const [options, setOptions] = useState<MeetingOptions>({});
  const enabled = useNoteSummarySettings((s) => s.enabled);
  const recordingId = useRecorderStore((s) => s.recordingId);
  const recording = useTranscriptsStore((s) =>
    here
      ? s.byNote[transcriptKey(workspaceId, noteId)]?.recordings.find((r) => r.id === recordingId)
      : undefined,
  );
  const audio = useRecorderStore((s) => s.audioStatus);
  const count = useMemo(() => (recording ? peopleIn(recording) : 0), [recording]);
  const elapsed = useElapsed();

  if (phase === "idle" || !here) {
    const elsewhere = phase !== "idle";
    return (
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          className={BUTTON}
          disabled={elsewhere || availability === "unavailable"}
          title={
            elsewhere
              ? t("recorder.elsewhere")
              : availability === "unavailable"
                ? t("recorder.unavailable")
                : availability === "signed-out"
                  ? t("recorder.needsSignIn")
                  : t("recorder.recordHint")
          }
          onClick={() => {
            if (availability === "signed-out") {
              tellFailure("signed-out", "note");
              return;
            }
            onStart();
            void startRecording(
              workspaceId,
              noteId,
              options.language || voiceLanguage(),
              options.participants ?? "auto",
              options,
            );
            setOptions({});
          }}
          data-testid="note-record"
        >
          <Mic className="size-3.5" aria-hidden="true" />
          {t("recorder.record")}
        </button>
        {!elsewhere && availability !== "unavailable" && (
          <RecordingOptions
            options={options}
            onChange={setOptions}
            voicePrint={voicePrint}
            enabled={enabled}
          />
        )}
      </div>
    );
  }

  const busy = phase === "starting" || phase === "pausing" || phase === "stopping" || reconnecting;
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      <div
        className="flex h-7 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-(--radius-control) border border-border pr-0.5 pl-2"
        data-testid="note-recorder"
        data-phase={phase}
        data-reconnecting={reconnecting || undefined}
      >
        {busy ? (
          <Loader2 className="size-3 animate-spin text-muted-foreground" aria-hidden="true" />
        ) : (
          <span
            className={cn(
              "size-2 rounded-full",
              phase === "recording" ? "bg-[var(--state-error-fg)]" : "bg-muted-foreground",
            )}
            aria-hidden="true"
          />
        )}
        <span className="ml-1 min-w-11 text-app-ui-sm tabular-nums text-foreground" aria-live="off">
          {clockOf(elapsed)}
        </span>
        <span className="mr-1 text-app-micro text-muted-foreground">
          {phase === "starting"
            ? t("recorder.starting")
            : phase === "stopping" || phase === "pausing"
              ? t("recorder.stopping")
              : phase === "paused"
                ? t("recorder.paused")
                : reconnecting
                  ? t("recorder.reconnecting")
                  : t("recorder.recording")}
        </span>
        <span className="hidden text-app-micro text-muted-foreground @min-[780px]/note:inline">
          {t("meeting.people", { count })}
        </span>
        {audio && (
          <span
            className={cn(
              "text-app-micro",
              audio === "failed" ? "text-[var(--state-error-fg)]" : "text-muted-foreground",
            )}
          >
            {t(audio === "failed" ? "meeting.notSaved" : "meeting.saved")}
          </span>
        )}
        <RecordWave live={phase === "recording" && !reconnecting} />
        {phase === "paused" ? (
          <button
            type="button"
            className={ICON_BUTTON}
            onClick={() => void resumeRecording()}
            aria-label={t("recorder.resume")}
            title={t("recorder.resume")}
            data-testid="note-record-resume"
          >
            <Mic className="size-3.5" />
          </button>
        ) : (
          <button
            type="button"
            className={ICON_BUTTON}
            disabled={phase !== "recording"}
            onClick={() => pauseRecording()}
            aria-label={t("recorder.pause")}
            title={t("recorder.pause")}
            data-testid="note-record-pause"
          >
            <Pause className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          className={ICON_BUTTON}
          disabled={phase !== "recording" && phase !== "paused"}
          onClick={stopRecording}
          aria-label={t("recorder.stop")}
          title={t("recorder.stop")}
          data-testid="note-record-stop"
        >
          <Square className="size-3" />
        </button>
      </div>
      {phase === "recording" && (
        <button
          type="button"
          className={BUTTON}
          onClick={markRecording}
          title={t("meeting.mark")}
          aria-label={t("meeting.mark")}
        >
          <Bookmark className="size-3.5 text-[var(--state-warning-fg)]" />
          {recording?.highlights?.length || t("meeting.mark")}
        </button>
      )}
    </div>
  );
}
