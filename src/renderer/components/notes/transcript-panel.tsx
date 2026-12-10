import { useVirtualizer } from "@tanstack/react-virtual";
import { Search, X } from "lucide-react";
import { type CSSProperties, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import { isLongEnoughToSummarize } from "../../../shared/notes/summary";
import type { TranscriptLine } from "../../../shared/notes/transcript";
import { clockOf, speakerName } from "../../../shared/notes/transcript-edits";
import { useRecorderStore } from "../../services/notes/recorder";
import { resumeSecondPasses } from "../../services/notes/second-pass";
import {
  loadTranscript,
  transcriptKey,
  useTranscriptsStore,
} from "../../services/notes/transcripts";
import { summarizeSavedRecording } from "../../services/notes/use-summaries";
import {
  loadVoiceMemory,
  NO_VOICE_SUGGESTIONS,
  useVoiceMemory,
  visibleVoiceSuggestions,
  voiceSuggestionKey,
} from "../../services/notes/voice-memory";
import { useNoteSummarySettings } from "../../state/stores/note-summary";
import { useUIStore } from "../../state/stores/ui";
import { showConfirmDialog } from "../ui/confirm-dialog";
import { showToast } from "../ui/toast";
import { writeTranscriptTask } from "./editor/transcript-task";
import { SpeakerNameDialog } from "./speaker-name-dialog";
import { summaryTaskRows } from "./summary-task-times";
import { LineMoveMenu } from "./transcript-line";
import {
  NO_RECORDINGS,
  NO_SUGGESTIONS,
  NO_SUMMARIES,
  NO_TASK_TIMES,
  NO_UNDECIDED,
  type TranscriptPanelProps,
} from "./transcript-panel-types";
import { PickedSpeaker, RecordingAftercare } from "./transcript-recording";

export type { TranscriptQuote, TranscriptReading } from "./transcript-panel-types";

import { Row } from "./transcript-row";
import {
  type Cast,
  castOf,
  isNamed,
  isNarrowed,
  readRecordings,
  type SpeakerFilter,
  speakerColor,
  type TranscriptJump,
  type TranscriptRow,
  transcriptJumpKey,
  transcriptRows,
} from "./transcript-rows";
import { NOTE_TEXT_MIN, TranscriptSash } from "./transcript-sash";
import { useSpeakerEditing, useTranscriptScroll } from "./transcript-speakers";

export const TranscriptPanel = memo(function TranscriptPanel({
  workspaceId,
  noteId,
  reading,
  summaries = NO_SUMMARIES,
  taskTimes = NO_TASK_TIMES,
  flushNote,
  onQuote,
  onTask,
  onShowTask,
  onClose,
  jump,
}: TranscriptPanelProps) {
  const { t } = useTranslation("notes");
  const readOnly = reading !== undefined;
  const file = useTranscriptsStore((s) =>
    readOnly ? reading : s.byNote[transcriptKey(workspaceId, noteId)],
  );
  const recordingHere = useRecorderStore(
    (s) => !readOnly && s.phase !== "idle" && s.workspaceId === workspaceId && s.noteId === noteId,
  );
  const liveId = useRecorderStore((s) => (recordingHere ? s.recordingId : null));
  const partial = useRecorderStore((s) => (recordingHere ? s.partial : null));
  const undecidedLines = useRecorderStore((s) => (recordingHere ? s.undecided : NO_UNDECIDED));
  const undecided = useMemo(() => new Set(undecidedLines), [undecidedLines]);
  const panel = useRef<HTMLElement>(null);
  const width = useUIStore((s) => s.noteTranscriptWidth);
  const share = useUIStore((s) => s.noteTranscriptShare);

  useEffect(() => {
    if (readOnly) return;
    void loadVoiceMemory();
    void loadTranscript(workspaceId, noteId).then(() => resumeSecondPasses(workspaceId, noteId));
  }, [readOnly, workspaceId, noteId]);

  const recordings = file?.recordings ?? NO_RECORDINGS;
  const latest = recordings.at(-1);
  const summaryOn = useNoteSummarySettings((s) => s.enabled);
  const summaryNext =
    !readOnly &&
    latest !== undefined &&
    summaryOn &&
    summaries[latest.id] === undefined &&
    isLongEnoughToSummarize(latest);
  const read = useMemo(() => readRecordings(recordings), [recordings]);
  const taskRows = useMemo(() => summaryTaskRows(read, taskTimes), [read, taskTimes]);
  const rerun = useCallback(
    async (recordingId: string) => {
      const confirmed = await showConfirmDialog({
        title: t("summary.rerun"),
        description: t("summary.rerunConfirm"),
        confirmLabel: t("summary.rerun"),
      });
      if (!confirmed || !flushNote) return;
      try {
        if (!(await flushNote())) throw new Error("Note save failed");
        await summarizeSavedRecording(workspaceId, noteId, recordingId, "rerun");
      } catch {
        showToast({ kind: "error", message: t("summary.actionFailed") });
      }
    },
    [flushNote, noteId, t, workspaceId],
  );
  const offered = useVoiceMemory((s) => s.byRecording);
  const suggestions = useMemo(
    () =>
      readOnly
        ? NO_SUGGESTIONS
        : new Map(
            recordings.map((recording) => [
              recording.id,
              visibleVoiceSuggestions(
                recording,
                offered[voiceSuggestionKey({ workspaceId, noteId, recordingId: recording.id })],
              ),
            ]),
          ),
    [readOnly, workspaceId, noteId, recordings, offered],
  );
  const bulkSuggestions = useMemo(
    () =>
      new Set(
        Array.from(suggestions)
          .filter(([, list]) => list.length > 1)
          .map(([id]) => id),
      ),
    [suggestions],
  );
  const partialSpeaker = partial?.speaker ?? null;
  const casts = useMemo(
    () =>
      new Map(recordings.map((r) => [r.id, castOf(r, r.id === liveId ? partialSpeaker : null)])),
    [recordings, liveId, partialSpeaker],
  );
  const names = useMemo(
    () =>
      [
        ...new Set(recordings.flatMap((r) => Object.values(r.speakers).map((n) => n.trim()))),
      ].filter(Boolean),
    [recordings],
  );
  const unnamed = useCallback((key: string) => t("transcript.speaker", { label: key }), [t]);

  const [speaker, setSpeaker] = useState<SpeakerFilter | null>(null);
  const [naming, setNaming] = useState<{ recordingId: string; keys: readonly string[] } | null>(
    null,
  );
  const namingRecording = naming ? recordings.find((r) => r.id === naming.recordingId) : undefined;
  const namingKey = naming?.keys[0];
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const view = useMemo(() => ({ speaker, query }), [speaker, query]);
  const narrowed = isNarrowed(view);
  const { rows, matches } = useMemo(
    () => transcriptRows(read, view, { recordingId: liveId, partial }, bulkSuggestions),
    [read, view, liveId, partial, bulkSuggestions],
  );

  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  const closeSearch = useCallback(() => {
    setSearching(false);
    setQuery("");
    searchToggleRef.current?.focus();
  }, []);

  const alone = useMemo(() => {
    if (!speaker) return null;
    const recording = recordings.find((r) => r.id === speaker.recordingId);
    const p = casts.get(speaker.recordingId)?.people.find((x) => x.person === speaker.person);
    if (recording && p) {
      return {
        name: speakerName(recording, p.keys[0] as string, unnamed),
        color: speakerColor(p.color),
      };
    }
    const { person } = speaker;
    return { name: isNamed(person) ? person : unnamed(person.slice(1)), color: null };
  }, [speaker, recordings, casts, unnamed]);

  const { pick, name, accept, moving, openMove, closeMove, moveTargets, move, merge } =
    useSpeakerEditing({ workspaceId, noteId, recordings, casts, unnamed, setSpeaker });

  const rename = useCallback((recordingId: string, keys: readonly string[]) => {
    setNaming({ recordingId, keys });
  }, []);

  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => (rows[i]?.kind === "recording" ? 64 : 46),
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 10,
    paddingStart: 8,
    paddingEnd: 8,
  });

  const viewKey = `${speaker?.recordingId ?? ""}\n${speaker?.person ?? ""}\n${query.trim()}`;
  const live = liveId !== null;

  const { setReveal, lit, setLit, total, onScroll } = useTranscriptScroll({
    scroller,
    virtualizer,
    rows,
    narrowed,
    live,
    viewKey,
  });

  const showInWhole = useCallback(
    (key: string) => {
      setReveal({ key });
      setSpeaker(null);
      setQuery("");
      setSearching(false);
      setLit(key);
    },
    [setReveal, setLit],
  );

  const lastJump = useRef<TranscriptJump | undefined>(undefined);
  useEffect(() => {
    if (!jump || jump === lastJump.current) return;
    const key = transcriptJumpKey(read, jump);
    if (!key) return;
    lastJump.current = jump;
    showInWhole(key);
  }, [jump, read, showInWhole]);

  const current = useRef({ casts, recordings, unnamed, onQuote, onTask });
  current.current = { casts, recordings, unnamed, onQuote, onTask };

  const quote = useCallback((recordingId: string, line: TranscriptLine) => {
    const { recordings: all, unnamed: label, onQuote: put } = current.current;
    const recording = all.find((r) => r.id === recordingId);
    if (!recording || !put) return;
    put({
      speaker: speakerName(recording, line.speaker, label),
      time: clockOf(line.startMs),
      text: line.text,
    });
  }, []);

  const taskOf = useCallback((recordingId: string, line: TranscriptLine) => {
    const { recordings: all, unnamed: label } = current.current;
    const recording = all.find((r) => r.id === recordingId);
    if (!recording || !line.text.trim()) return null;
    return {
      recordingId,
      voice: line.speaker,
      speaker: speakerName(recording, line.speaker, label),
      at: Math.round(line.startMs),
      text: line.text,
    };
  }, []);
  const addTask = useCallback(
    (recordingId: string, line: TranscriptLine) => {
      const task = taskOf(recordingId, line);
      if (task) current.current.onTask?.(task);
    },
    [taskOf],
  );
  const dragTask = useCallback(
    (recordingId: string, line: TranscriptLine, data: DataTransfer) => {
      const task = taskOf(recordingId, line);
      if (task) writeTranscriptTask(data, task);
    },
    [taskOf],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (speaker) setSpeaker(null);
    else if (searching) closeSearch();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <aside
      ref={panel}
      className={cn(
        "relative flex h-(--transcript-share) min-h-0 shrink-0 flex-col border-t border-border",
        "@min-[720px]/note:h-auto @min-[720px]/note:w-(--transcript-width) @min-[720px]/note:max-w-[calc(100%-var(--note-text-min))] @min-[720px]/note:border-t-0 @min-[720px]/note:border-l",
      )}
      style={
        {
          "--transcript-share": `${share * 100}%`,
          "--transcript-width": `${width}px`,
          "--note-text-min": `${NOTE_TEXT_MIN}px`,
        } as CSSProperties
      }
      aria-label={t("transcript.title")}
      data-testid="note-transcript"
      onKeyDown={onKeyDown}
    >
      <TranscriptSash beside panel={panel} />
      <TranscriptSash beside={false} panel={panel} />
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-3">
        <span className="shrink-0 whitespace-nowrap text-app-ui-sm font-medium text-foreground">
          {t("transcript.title")}
        </span>
        <div className="mr-auto flex min-w-0 pl-1">
          {alone && (
            <PickedSpeaker
              name={alone.name}
              color={alone.color}
              onClear={() => {
                setSpeaker(null);
                scroller.current?.focus({ preventScroll: true });
              }}
            />
          )}
        </div>
        {recordings.length > 0 && (
          <button
            ref={searchToggleRef}
            type="button"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-(--radius-control) text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground aria-pressed:bg-[var(--state-active-bg)] aria-pressed:text-foreground"
            onClick={() => (searching ? closeSearch() : setSearching(true))}
            aria-label={t("transcript.search")}
            aria-pressed={searching}
            title={t("transcript.search")}
            data-testid="transcript-search-toggle"
          >
            <Search className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-(--radius-control) text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground"
          onClick={onClose}
          aria-label={t("transcript.hide")}
          title={t("transcript.hide")}
        >
          <X className="size-3.5" />
        </button>
      </div>
      {searching && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              if (query) setQuery("");
              else if (speaker) setSpeaker(null);
              else closeSearch();
            }}
            placeholder={t("transcript.searchPlaceholder")}
            aria-label={t("transcript.search")}
            className="h-7 min-w-0 flex-1 rounded-(--radius-control) border border-border bg-transparent px-2 text-app-ui-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
            data-testid="transcript-search"
          />
          {query.trim() && (
            <span
              className="shrink-0 text-app-micro text-muted-foreground tabular-nums"
              aria-live="polite"
              data-testid="transcript-search-count"
            >
              {matches}
            </span>
          )}
        </div>
      )}
      {!readOnly && latest && latest.id !== liveId && (
        <RecordingAftercare
          workspaceId={workspaceId}
          noteId={noteId}
          recording={latest}
          summaryNext={summaryNext}
        />
      )}
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto outline-none"
        tabIndex={-1}
        onScroll={onScroll}
      >
        {file === undefined ? null : recordings.length === 0 ? (
          <p className="px-4 py-8 text-center text-app-ui-sm text-muted-foreground">
            {t("transcript.empty")}
          </p>
        ) : (
          <div className="relative w-full" style={{ height: total }}>
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index] as TranscriptRow;
              return (
                <div
                  key={item.key}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  className="absolute top-0 left-0 w-full px-3 pb-1.5"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <Row
                    row={row}
                    cast={casts.get(row.recording.id) as Cast}
                    workspaceId={workspaceId}
                    noteId={noteId}
                    live={row.recording.id === liveId}
                    undecided={
                      row.recording.id === liveId &&
                      (row.kind === "line"
                        ? undecided.has(row.line.startMs)
                        : row.kind === "partial" && row.recording.voicePrint === true)
                    }
                    latest={row.recording.id === latest?.id}
                    first={item.index === 0}
                    picked={speaker}
                    suggestions={suggestions.get(row.recording.id) ?? NO_VOICE_SUGGESTIONS}
                    narrowed={narrowed}
                    lit={lit === row.key}
                    summaryTask={taskRows.has(row.key)}
                    summarizing={summaries[row.recording.id]?.state === "running"}
                    readOnly={readOnly}
                    lengthMs={reading?.lengthMs[row.recording.id]}
                    onRerun={rerun}
                    unnamed={unnamed}
                    onPick={pick}
                    onRename={rename}
                    onAccept={accept}
                    onMerge={merge}
                    onSpeaker={readOnly ? undefined : openMove}
                    onQuote={readOnly ? undefined : quote}
                    onTask={readOnly ? undefined : addTask}
                    onDragTask={readOnly ? undefined : dragTask}
                    onShowTask={onShowTask}
                    onShowInWhole={showInWhole}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
      {naming && namingRecording && namingKey && (
        <SpeakerNameDialog
          speaker={speakerName(namingRecording, namingKey, unnamed)}
          initial={namingRecording.speakers[namingKey] ?? ""}
          names={names}
          workspaceId={workspaceId}
          noteId={noteId}
          takes={namingRecording.takes}
          audioRemoved={namingRecording.audioRemoved === true}
          onSave={(value, remember) => {
            setNaming(null);
            name(naming.recordingId, naming.keys, value, remember);
          }}
          onClose={() => setNaming(null)}
        />
      )}
      {!readOnly && (
        <LineMoveMenu
          point={moving?.point ?? null}
          targets={moveTargets}
          onMove={move}
          onClose={closeMove}
        />
      )}
    </aside>
  );
});
