import { Loader2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import {
  peopleIn,
  protectedVoiceCount,
  shouldPromptSpeakerCount,
  type TranscriptRecording,
} from "../../../shared/notes/transcript";
import { regroupKey, regroupRecording, useRegroupStore } from "../../services/notes/regroup";
import { summarizeIfSettled, useSecondPassStore } from "../../services/notes/second-pass";
import { updateRecording } from "../../services/notes/transcripts";
import { useVoicePrintAvailable } from "../../services/notes/voice-print";
import { Button } from "../ui/button";
import { RegroupDialog } from "./regroup-dialog";

export function useRecordingWork(
  workspaceId: string,
  noteId: string,
  recording: TranscriptRecording,
) {
  const { t } = useTranslation("notes");
  const refining = useSecondPassStore((s) => Boolean(s.running[recording.id]));
  const progress = useRegroupStore(
    (s) => s.progress[regroupKey(workspaceId, noteId, recording.id)],
  );
  const voicePrint = useVoicePrintAvailable();
  const regroupReason =
    recording.audioRemoved || recording.takes.length === 0
      ? t("transcript.regroup.audioMissing")
      : !voicePrint
        ? t("transcript.regroup.modelUnavailable")
        : refining || progress !== undefined
          ? t("transcript.regroup.busy")
          : !recording.lines.length
            ? t("transcript.regroup.noSpeech")
            : null;
  return { refining, progress, regroupReason };
}

export function SpeakerCountPrompt({
  workspaceId,
  noteId,
  recording,
  summaryNext,
  className,
}: {
  workspaceId: string;
  noteId: string;
  recording: TranscriptRecording;
  summaryNext: boolean;
  className?: string;
}) {
  const { t } = useTranslation("notes");
  const [open, setOpen] = useState(false);
  const settle = () => {
    if (summaryNext) void summarizeIfSettled(workspaceId, noteId, recording.id);
  };
  const regroup = async (count: number) => {
    setOpen(false);
    await regroupRecording(workspaceId, noteId, recording.id, count);
    settle();
  };
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-(--radius-control) border border-[var(--state-warning-border)] bg-[var(--state-warning-bg)] px-2 py-1.5",
        className,
      )}
      data-testid="speaker-count-prompt"
    >
      <p className="text-app-ui-sm text-[var(--state-warning-fg)]">
        {t("transcript.regroup.prompt", { count: peopleIn(recording) })}
      </p>
      {summaryNext && (
        <p className="text-app-micro text-muted-foreground">{t("transcript.after.summaryWaits")}</p>
      )}
      <div className="flex flex-wrap items-center gap-1">
        {[2, 3, 4, 5, 6]
          .filter((count) => count >= protectedVoiceCount(recording))
          .map((count) => (
            <Button
              key={count}
              size="sm"
              type="button"
              variant="outline"
              className="h-6 px-2"
              onClick={() => void regroup(count)}
            >
              {count}
            </Button>
          ))}
        <Button
          size="sm"
          type="button"
          variant="outline"
          className="h-6 px-2"
          onClick={() => setOpen(true)}
        >
          {t("transcript.regroup.custom")}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          className="ml-auto h-6 px-2"
          onClick={() => {
            updateRecording(workspaceId, noteId, recording.id, (r) => ({
              ...r,
              speakerPromptDismissed: true,
            }));
            settle();
          }}
        >
          {t("common:action.close")}
        </Button>
      </div>
      {open && (
        <RegroupDialog
          recording={recording}
          onRegroup={(count) => void regroup(count)}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

export function RecordingAftercare({
  workspaceId,
  noteId,
  recording,
  summaryNext,
}: {
  workspaceId: string;
  noteId: string;
  recording: TranscriptRecording;
  summaryNext: boolean;
}) {
  const { t } = useTranslation("notes");
  const { refining, progress, regroupReason } = useRecordingWork(workspaceId, noteId, recording);
  if (refining || progress !== undefined) {
    return (
      <p
        className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1.5 text-app-ui-sm text-muted-foreground"
        role="status"
        data-testid="recording-aftercare"
      >
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
        <span className="min-w-0 truncate">
          {progress !== undefined
            ? t("transcript.regroup.progress", { percent: progress })
            : t("transcript.refining")}
          {summaryNext && ` · ${t("transcript.after.thenSummary")}`}
        </span>
      </p>
    );
  }
  if (regroupReason || !shouldPromptSpeakerCount(recording)) return null;
  return (
    <div className="shrink-0 border-b border-border px-3 py-2" data-testid="recording-aftercare">
      <SpeakerCountPrompt
        workspaceId={workspaceId}
        noteId={noteId}
        recording={recording}
        summaryNext={summaryNext}
      />
    </div>
  );
}
