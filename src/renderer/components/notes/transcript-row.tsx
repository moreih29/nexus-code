import { useTranslation } from "react-i18next";
import type { TranscriptLine } from "../../../shared/notes/transcript";
import { speakerName } from "../../../shared/notes/transcript-edits";
import type { VoiceNameSuggestion } from "../../../shared/notes/voice-names";
import { useRecordingPaused } from "../../services/notes/recorder-state";
import { Button } from "../ui/button";
import type { DropdownMenuPoint } from "../ui/dropdown-menu";
import { takeAt } from "./meeting-panel";
import type { InkTrail } from "./transcript-ink";
import { LineRow, PartialRow } from "./transcript-line";
import { RecordingHeading, RecordingHeadingView } from "./transcript-recording";
import {
  type Cast,
  isPicked,
  type SpeakerFilter,
  speakerColor,
  type TranscriptRow,
} from "./transcript-rows";

export function Row({
  row,
  sizes,
  play,
  cast,
  workspaceId,
  noteId,
  live,
  undecided,
  latest,
  first,
  picked,
  suggestions,
  narrowed,
  lit,
  summaryTask,
  summarizing,
  readOnly,
  lengthMs,
  trail,
  newest,
  onRerun,
  unnamed,
  onPick,
  onRename,
  onAccept,
  onMerge,
  onSpeaker,
  onQuote,
  onTask,
  onDragTask,
  onShowTask,
  onShowInWhole,
}: {
  row: TranscriptRow;
  sizes: Record<string, number>;
  play: (file: string, offset: number, start: number, end: number) => void;
  cast: Cast;
  workspaceId: string;
  noteId: string;
  live: boolean;
  undecided: boolean;
  latest: boolean;
  first: boolean;
  picked: SpeakerFilter | null;
  suggestions: readonly VoiceNameSuggestion[];
  narrowed: boolean;
  lit: boolean;
  summaryTask: boolean;
  summarizing: boolean;
  readOnly: boolean;
  lengthMs: number | undefined;
  trail: InkTrail;
  newest: boolean;
  onRerun: (recordingId: string) => void;
  unnamed: (key: string) => string;
  onPick: (recordingId: string, person: string) => void;
  onRename: (recordingId: string, keys: readonly string[]) => void;
  onAccept: (recordingId: string, suggestions: readonly VoiceNameSuggestion[]) => void;
  onMerge: (recordingId: string, from: string, to: string) => void;
  onSpeaker?: (recordingId: string, line: TranscriptLine, point: DropdownMenuPoint) => void;
  onQuote?: (recordingId: string, line: TranscriptLine) => void;
  onTask?: (recordingId: string, line: TranscriptLine) => void;
  onDragTask?: (recordingId: string, line: TranscriptLine, data: DataTransfer) => void;
  onShowTask?: (recordingId: string, line: TranscriptLine) => void;
  onShowInWhole: (rowKey: string) => void;
}) {
  const { t } = useTranslation("notes");
  const { recording } = row;
  switch (row.kind) {
    case "recording": {
      const person =
        picked && cast.people.find((p) => isPicked(picked, recording.id, p.person))?.person;
      if (readOnly) {
        return (
          <RecordingHeadingView
            recording={recording}
            cast={cast}
            first={first}
            picked={person || null}
            lengthMs={lengthMs}
            onPick={onPick}
          />
        );
      }
      return (
        <RecordingHeading
          bytes={
            recording.audioRemoved
              ? 0
              : recording.takes.every((t) => sizes[t.file] !== undefined)
                ? recording.takes.reduce((sum, t) => sum + sizes[t.file], 0)
                : undefined
          }
          workspaceId={workspaceId}
          noteId={noteId}
          recording={recording}
          cast={cast}
          live={live}
          promptAbove={latest}
          summarizing={summarizing}
          onRerun={onRerun}
          first={first}
          picked={person || null}
          suggestions={suggestions}
          onPick={onPick}
          onRename={onRename}
          onAccept={onAccept}
          onMerge={onMerge}
        />
      );
    }
    case "line": {
      const suggestion = suggestions.find((s) => s.key === row.line.speaker);
      const take = takeAt(recording, row.line.startMs);
      const marked = recording.highlights?.some(
        (at) => at >= row.line.startMs && at <= row.line.endMs,
      );
      return (
        <LineRow
          rowKey={row.key}
          marked={marked}
          onPlay={
            take && sizes[take.file] > 0
              ? () => play(take.file, take.offsetMs, row.line.startMs, row.line.endMs)
              : undefined
          }
          recordingId={recording.id}
          line={row.line}
          name={
            suggestion
              ? t("voiceMemory.suggestion", { name: suggestion.name })
              : speakerName(recording, row.line.speaker, unnamed)
          }
          suggested={suggestion !== undefined}
          undecided={undecided}
          color={speakerColor(cast.colorOf(row.line.speaker))}
          marks={row.marks}
          narrowed={narrowed}
          lit={lit}
          summaryTask={summaryTask}
          trail={live ? trail : undefined}
          newest={newest}
          onSpeaker={onSpeaker}
          onQuote={onQuote}
          onTask={onTask}
          onDragTask={onDragTask}
          onShowTask={onShowTask}
          onShowInWhole={onShowInWhole}
        />
      );
    }
    case "partial": {
      const suggestion = suggestions.find((s) => s.key === row.speaker);
      return (
        <PartialRow
          name={
            suggestion
              ? t("voiceMemory.suggestion", { name: suggestion.name })
              : speakerName(recording, row.speaker, unnamed)
          }
          suggested={suggestion !== undefined}
          undecided={undecided}
          color={speakerColor(cast.colorOf(row.speaker))}
          text={row.text}
          marks={row.marks}
          trail={trail}
        />
      );
    }
    case "accept-suggestions":
      return (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onAccept(recording.id, suggestions)}
        >
          {t("voiceMemory.acceptAll")}
        </Button>
      );
    case "quiet":
      return <Quiet live={live} />;
  }
}

function Quiet({ live }: { live: boolean }) {
  const { t } = useTranslation("notes");
  const paused = useRecordingPaused();
  return (
    <p className="py-1 text-app-ui-sm text-muted-foreground">
      {live && !paused ? t("transcript.listening") : t("transcript.nothing")}
    </p>
  );
}
