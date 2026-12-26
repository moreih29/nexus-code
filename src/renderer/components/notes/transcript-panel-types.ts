import type { TranscriptLine, TranscriptRecording } from "../../../shared/notes/transcript";
import type { VoiceNameSuggestion } from "../../../shared/notes/voice-names";
import type { HeardPart } from "../../services/notes/heard";
import type { RecordingSummaries } from "../../services/notes/use-summaries";
import type { DropdownMenuPoint } from "../ui/dropdown-menu";
import type { TranscriptTask } from "./editor/transcript-task";
import type { SummaryTaskTimes } from "./summary-task-times";
import type { TranscriptJump } from "./transcript-rows";

export const NO_RECORDINGS: readonly TranscriptRecording[] = [];

export const NO_SUMMARIES: RecordingSummaries = {};

export const NO_TASK_TIMES: SummaryTaskTimes = new Map();

export const NO_SPOKEN: readonly HeardPart[] = [];
export const NO_UNDECIDED: readonly number[] = [];

export const NO_SUGGESTIONS: ReadonlyMap<string, readonly VoiceNameSuggestion[]> = new Map();

export interface TranscriptReading {
  readonly recordings: readonly TranscriptRecording[];
  readonly lengthMs: Readonly<Record<string, number>>;
}

export type TranscriptPanelProps = {
  workspaceId: string;
  noteId: string;
  onClose: () => void;
  jump?: TranscriptJump;
} & (
  | {
      reading?: undefined;
      summaries: RecordingSummaries;
      taskTimes: SummaryTaskTimes;
      flushNote: () => Promise<boolean>;
      onQuote: (line: TranscriptTask) => void;
      onTask: (task: TranscriptTask) => void;
      onShowTask: (recordingId: string, line: TranscriptLine) => void;
    }
  | {
      reading: TranscriptReading;
      summaries?: undefined;
      taskTimes?: undefined;
      flushNote?: undefined;
      onQuote?: undefined;
      onTask?: undefined;
      onShowTask?: undefined;
    }
);

export const STUCK_PX = 40;

export const LIT_MS = 1600;

export interface Moving {
  readonly recordingId: string;
  readonly line: TranscriptLine;
  readonly point: DropdownMenuPoint;
}
