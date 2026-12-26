import { Ear, Layers2, Loader2, MoreHorizontal, Sparkles, Trash2 } from "lucide-react";
import { memo, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import { dateTimeFormat } from "@/utils/intl-format";
import { isLongEnoughToSummarize } from "../../../shared/notes/summary";
import {
  recordingMs,
  shouldPromptSpeakerCount,
  type TranscriptRecording,
} from "../../../shared/notes/transcript";
import { clockOf, speakerName } from "../../../shared/notes/transcript-edits";
import type { VoiceNameSuggestion } from "../../../shared/notes/voice-names";
import { formatBytes } from "../../../shared/util/format-bytes";
import { useRecordingPaused } from "../../services/notes/recorder-state";
import { regroupRecording } from "../../services/notes/regroup";
import { removeRecording } from "../../services/notes/transcripts";
import {
  canSuggestNames,
  clearVoiceSuggestions,
  rejectVoiceSuggestion,
  searchVoiceSuggestions,
  useVoiceMemory,
  voiceSuggestionKey,
} from "../../services/notes/voice-memory";
import { showConfirmDialog } from "../ui/confirm-dialog";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuText,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { showToast } from "../ui/toast";
import { RegroupDialog } from "./regroup-dialog";
import { SpeakerCountPrompt, useRecordingWork } from "./transcript-aftercare";
import { type Cast, isNamed, speakerColor } from "./transcript-rows";
import { SpeakerChip } from "./transcript-speaker-chip";

export { RecordingAftercare } from "./transcript-aftercare";
export { PickedSpeaker } from "./transcript-speaker-chip";

function RecordingLine({
  recording,
  lengthMs,
  children,
}: {
  recording: TranscriptRecording;
  lengthMs?: number;
  children?: ReactNode;
}) {
  const { i18n } = useTranslation("notes");
  const startedAt = dateTimeFormat(i18n.language || "en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(recording.startedAt));
  return (
    <div className="flex min-h-8 items-center gap-1.5 py-1 text-app-micro text-muted-foreground">
      <span className="truncate">
        {startedAt} · {clockOf(Math.max(lengthMs ?? 0, recordingMs(recording)))}
      </span>
      {children}
    </div>
  );
}

function Participants({ recording }: { recording: TranscriptRecording }) {
  const { t } = useTranslation("notes");
  if (recording.participantCount === undefined || recording.participantCount === "auto")
    return null;
  return (
    <span className="shrink-0 whitespace-nowrap">
      {recording.participantCount === "7+"
        ? t("transcript.participantsMany")
        : t("transcript.participants", { count: recording.participantCount })}
    </span>
  );
}

export const RecordingHeadingView = memo(function RecordingHeadingView({
  recording,
  cast,
  first,
  picked,
  lengthMs,
  onPick,
}: {
  recording: TranscriptRecording;
  cast: Cast;
  first: boolean;
  picked: string | null;
  lengthMs?: number;
  onPick: (recordingId: string, person: string) => void;
}) {
  const { t } = useTranslation("notes");
  const unnamed = (key: string) => t("transcript.speaker", { label: key });
  return (
    <div className={cn(!first && "pt-2.5")} data-testid="transcript-recording">
      <RecordingLine recording={recording} lengthMs={lengthMs}>
        <Participants recording={recording} />
      </RecordingLine>
      {cast.people.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {cast.people.map(({ person, keys, color }) => (
            <SpeakerChip
              key={person}
              name={speakerName(recording, keys[0] as string, unnamed)}
              named={isNamed(person)}
              color={speakerColor(color)}
              picked={picked === person}
              onPick={() => onPick(recording.id, person)}
            />
          ))}
        </div>
      )}
    </div>
  );
});

function LiveState() {
  const { t } = useTranslation("notes");
  const paused = useRecordingPaused();
  return (
    <span
      className={cn("shrink-0 whitespace-nowrap", !paused && "text-[var(--state-error-fg)]")}
      data-testid="transcript-live"
    >
      {t(paused ? "recorder.paused" : "transcript.live")}
    </span>
  );
}

export const RecordingHeading = memo(function RecordingHeading({
  workspaceId,
  noteId,
  recording,
  cast,
  live,
  summarizing,
  onRerun,
  first,
  picked,
  suggestions,
  onPick,
  onRename,
  onAccept,
  onMerge,
  promptAbove,
  bytes,
}: {
  workspaceId: string;
  noteId: string;
  recording: TranscriptRecording;
  cast: Cast;
  live: boolean;
  promptAbove: boolean;
  bytes?: number;
  summarizing: boolean;
  onRerun: (recordingId: string) => void;
  first: boolean;
  picked: string | null;
  suggestions: readonly VoiceNameSuggestion[];
  onPick: (recordingId: string, person: string) => void;
  onRename: (recordingId: string, keys: readonly string[]) => void;
  onAccept: (recordingId: string, suggestions: readonly VoiceNameSuggestion[]) => void;
  onMerge: (recordingId: string, from: string, to: string) => void;
}) {
  const { t } = useTranslation("notes");
  const ref = { workspaceId, noteId, recordingId: recording.id };
  const memoryStatus = useVoiceMemory((s) => s.status);
  const searching = useVoiceMemory((s) => s.searching[voiceSuggestionKey(ref)]);
  const { refining, progress, regroupReason } = useRecordingWork(workspaceId, noteId, recording);
  const [regroupOpen, setRegroupOpen] = useState(false);
  const refined = recording.takes.length > 0 && recording.takes.every((tk) => tk.pass === "done");
  const unnamed = (key: string) => t("transcript.speaker", { label: key });
  const choices = cast.people.map(({ keys, color }) => ({
    key: keys[0] as string,
    name: speakerName(recording, keys[0] as string, unnamed),
    color: speakerColor(color),
  }));
  const prompt = !live && !promptAbove && !regroupReason && shouldPromptSpeakerCount(recording);
  const regroup = (count: number) => {
    setRegroupOpen(false);
    void regroupRecording(workspaceId, noteId, recording.id, count);
  };

  const findNames = async () => {
    const result = await searchVoiceSuggestions(ref);
    if (result === "empty") showToast({ kind: "info", message: t("voiceMemory.noMatch") });
    if (result === "failed" || result === "unavailable") {
      showToast({ kind: "error", message: t("voiceMemory.findFailed") });
    }
  };

  const remove = async (text: boolean) => {
    if (
      !text &&
      !(await showConfirmDialog({
        title: t("meeting.delete"),
        description: t("meeting.deleteHint", { size: bytes ? formatBytes(bytes, "notes") : "" }),
        confirmLabel: t("transcript.removeAudio"),
        variant: "destructive",
      }))
    )
      return;
    clearVoiceSuggestions(ref);
    try {
      await removeRecording(workspaceId, noteId, recording.id, text);
    } catch (e) {
      showToast({
        kind: "error",
        message: t("transcript.removeFailed", {
          message: e instanceof Error ? e.message : String(e),
        }),
      });
    }
  };

  const removeAll = async () => {
    const ok = await showConfirmDialog({
      title: t("transcript.removeConfirm.title"),
      description: t("transcript.removeConfirm.description"),
      confirmLabel: t("transcript.removeConfirm.confirm"),
      variant: "destructive",
    });
    if (ok) await remove(true);
  };

  return (
    <div className={cn(!first && "pt-2.5")} data-testid="transcript-recording">
      <RecordingLine recording={recording}>
        {live ? (
          <LiveState />
        ) : progress !== undefined ? (
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap" role="status">
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            {t("transcript.regroup.progress", { percent: progress })}
          </span>
        ) : searching ? (
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap" role="status">
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            {t("voiceMemory.finding")}
          </span>
        ) : refining ? (
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            {t("transcript.refining")}
          </span>
        ) : refined ? (
          <span className="shrink-0">{t("transcript.refined")}</span>
        ) : null}
        <Participants recording={recording} />
        {!live && recording.recordedOn && (
          <span className="shrink-0" title={recording.recordedOn}>
            {t("meeting.recordedElsewhere")}
          </span>
        )}
        {!live && bytes !== undefined && (
          <span className="shrink-0">
            {bytes ? formatBytes(bytes, "notes") : t("meeting.noAudio")}
          </span>
        )}
        {!live && (
          <DropdownMenuRoot>
            <DropdownMenuTrigger>
              <button
                type="button"
                className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-[var(--state-hover-bg)] hover:text-foreground"
                aria-label={t("editor.more")}
                title={t("editor.more")}
              >
                <MoreHorizontal className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={
                  summarizing ||
                  refining ||
                  progress !== undefined ||
                  !isLongEnoughToSummarize(recording)
                }
                onSelect={() => onRerun(recording.id)}
              >
                <span className="flex items-center gap-2">
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  {t("summary.rerun")}
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={Boolean(regroupReason) || bytes === 0}
                onSelect={() => setRegroupOpen(true)}
              >
                <span className="flex items-center gap-2">
                  <Layers2 className="size-3.5" aria-hidden="true" />
                  {t("transcript.regroup.menu")}
                </span>
              </DropdownMenuItem>
              {memoryStatus?.available && memoryStatus.suggest && (
                <DropdownMenuItem
                  disabled={
                    bytes === 0 ||
                    Boolean(regroupReason || searching) ||
                    !canSuggestNames(memoryStatus)
                  }
                  onSelect={() => void findNames()}
                >
                  <span className="flex items-center gap-2">
                    <Ear className="size-3.5" aria-hidden="true" />
                    {t("voiceMemory.find")}
                  </span>
                </DropdownMenuItem>
              )}
              {regroupReason && <DropdownMenuText muted>{regroupReason}</DropdownMenuText>}
              {!recording.audioRemoved && bytes !== 0 && (
                <DropdownMenuItem
                  disabled={progress !== undefined}
                  onSelect={() => void remove(false)}
                >
                  <span className="flex items-center gap-2">
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    {t("transcript.removeAudio")}
                  </span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem disabled={progress !== undefined} onSelect={() => void removeAll()}>
                <span className="flex items-center gap-2">
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  {t("transcript.removeAll")}
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuRoot>
        )}
      </RecordingLine>
      {prompt && (
        <SpeakerCountPrompt
          workspaceId={workspaceId}
          noteId={noteId}
          recording={recording}
          className="mb-2"
        />
      )}
      {regroupOpen && !regroupReason && (
        <RegroupDialog
          recording={recording}
          onRegroup={regroup}
          onClose={() => setRegroupOpen(false)}
        />
      )}
      {cast.people.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {cast.people.map(({ person, keys, color }) => {
            const key = keys[0] as string;
            const suggestion = suggestions.find((s) => s.key === key);
            return (
              <SpeakerChip
                key={person}
                name={speakerName(recording, key, unnamed)}
                named={isNamed(person)}
                color={speakerColor(color)}
                picked={picked === person}
                suggestion={suggestion?.name}
                mergeTargets={choices.filter((choice) => choice.key !== key)}
                onPick={() => onPick(recording.id, person)}
                onRename={() => onRename(recording.id, keys)}
                onAccept={suggestion ? () => onAccept(recording.id, [suggestion]) : undefined}
                onReject={
                  suggestion ? () => void rejectVoiceSuggestion(ref, suggestion) : undefined
                }
                onMerge={(to) => onMerge(recording.id, key, to)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
});
