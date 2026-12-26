import type { Virtualizer } from "@tanstack/react-virtual";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  type UIEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { TranscriptLine, TranscriptRecording } from "../../../shared/notes/transcript";
import {
  newSpeakerKey,
  type SpeakerMoveScope,
  speakerName,
} from "../../../shared/notes/transcript-edits";
import type { VoiceNameSuggestion } from "../../../shared/notes/voice-names";
import { cutText } from "../../../shared/util/cut-text";
import { liveVoiceNameSamples, moveLine } from "../../services/notes/recorder";
import { nameSpeaker, transcriptKey, useTranscriptsStore } from "../../services/notes/transcripts";
import {
  currentVoiceSuggestions,
  dismissVoiceSuggestions,
  hasVoiceAudio,
  rememberNamedVoice,
} from "../../services/notes/voice-memory";
import type { DropdownMenuPoint } from "../ui/dropdown-menu";
import { showToast } from "../ui/toast";
import { consentToVoiceMemory } from "./speaker-name-dialog";
import type { LineTarget } from "./transcript-line";
import { LIT_MS, type Moving, STUCK_PX } from "./transcript-panel-types";
import {
  type Cast,
  isPicked,
  personOf,
  type SpeakerFilter,
  speakerColor,
  type TranscriptRow,
} from "./transcript-rows";

export function useSpeakerEditing({
  workspaceId,
  noteId,
  recordings,
  casts,
  unnamed,
  setSpeaker,
}: {
  workspaceId: string;
  noteId: string;
  recordings: readonly TranscriptRecording[];
  casts: ReadonlyMap<string, Cast>;
  unnamed: (key: string) => string;
  setSpeaker: Dispatch<SetStateAction<SpeakerFilter | null>>;
}) {
  const { t } = useTranslation("notes");
  const current = useRef({ recordings });
  current.current = { recordings };
  const pick = useCallback(
    (recordingId: string, person: string) => {
      setSpeaker((now) => (isPicked(now, recordingId, person) ? null : { recordingId, person }));
    },
    [setSpeaker],
  );

  const name = useCallback(
    (recordingId: string, keys: readonly string[], value: string, remember: boolean) => {
      const recordingNow = () =>
        useTranscriptsStore
          .getState()
          .byNote[transcriptKey(workspaceId, noteId)]?.recordings.find((r) => r.id === recordingId);
      const first = keys[0];
      const before = recordingNow();
      if (!before || first === undefined) return;
      const was = personOf(before, first);
      const ref = { workspaceId, noteId, recordingId };
      const confirmed = cutText(value.trim(), 80);
      if (confirmed) dismissVoiceSuggestions(ref, keys);
      for (const key of keys) nameSpeaker(workspaceId, noteId, recordingId, key, confirmed);
      const after = recordingNow();
      if (!after) return;
      const is = personOf(after, first);
      setSpeaker((now) => (isPicked(now, recordingId, was) ? { recordingId, person: is } : now));
      if (remember && confirmed && hasVoiceAudio(after)) {
        void consentToVoiceMemory()
          .then(
            (status) =>
              status &&
              rememberNamedVoice(ref, keys, confirmed, status, () => liveVoiceNameSamples(ref)),
          )
          .catch(() => showToast({ kind: "error", message: t("voiceMemory.saveFailed") }));
      }
    },
    [workspaceId, noteId, t, setSpeaker],
  );

  const accept = useCallback(
    (recordingId: string, offered: readonly VoiceNameSuggestion[]) => {
      const current = currentVoiceSuggestions({ workspaceId, noteId, recordingId });
      for (const suggestion of offered) {
        if (current.some((s) => s.key === suggestion.key && s.name === suggestion.name)) {
          name(recordingId, [suggestion.key], suggestion.name, true);
        }
      }
    },
    [workspaceId, noteId, name],
  );

  const [moving, setMoving] = useState<Moving | null>(null);
  const openMove = useCallback(
    (recordingId: string, line: TranscriptLine, point: DropdownMenuPoint) =>
      setMoving({ recordingId, line, point }),
    [],
  );
  const closeMove = useCallback(() => setMoving(null), []);
  const moveTargets = useMemo((): LineTarget[] => {
    if (!moving) return [];
    const recording = recordings.find((r) => r.id === moving.recordingId);
    const cast = casts.get(moving.recordingId);
    if (!recording || !cast) return [];
    const own = cast.personOf(moving.line.speaker);
    return cast.people
      .filter((p) => p.person !== own)
      .map((p) => ({
        key: p.keys[0] as string,
        name: speakerName(recording, p.keys[0] as string, unnamed),
        color: speakerColor(p.color),
      }));
  }, [moving, recordings, casts, unnamed]);
  const applyMove = useCallback(
    (recording: TranscriptRecording, line: TranscriptLine, to: string, scope: SpeakerMoveScope) => {
      moveLine(workspaceId, noteId, recording.id, line, to, scope);
      if (scope !== "all") return;
      const updated = useTranscriptsStore
        .getState()
        .byNote[transcriptKey(workspaceId, noteId)]?.recordings.find((r) => r.id === recording.id);
      if (!updated || updated === recording) return;
      const source = personOf(recording, line.speaker);
      const target = personOf(recording, to);
      setSpeaker((now) =>
        now?.recordingId === recording.id && (now.person === source || now.person === target)
          ? { recordingId: recording.id, person: personOf(updated, to) }
          : now,
      );
    },
    [workspaceId, noteId, setSpeaker],
  );
  const move = useCallback(
    (to: string | null, scope: SpeakerMoveScope) => {
      if (!moving) return;
      const recording = current.current.recordings.find((r) => r.id === moving.recordingId);
      if (recording) applyMove(recording, moving.line, to ?? newSpeakerKey(recording), scope);
    },
    [moving, applyMove],
  );
  const merge = useCallback(
    (recordingId: string, from: string, to: string) => {
      const recording = current.current.recordings.find((r) => r.id === recordingId);
      const line = recording?.lines.find((l) => l.speaker === from);
      if (recording && line) applyMove(recording, line, to, "all");
    },
    [applyMove],
  );
  return { pick, name, accept, moving, openMove, closeMove, moveTargets, move, merge };
}

interface RowPlace {
  readonly key: string;
  readonly passed: number;
}

const REWRAP_MS = 400;

export function useTranscriptScroll({
  scroller,
  virtualizer,
  rows,
  narrowed,
  live,
  viewKey,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  rows: readonly TranscriptRow[];
  narrowed: boolean;
  live: boolean;
  viewKey: string;
}) {
  const stuck = useRef(true);
  const shownTop = useRef<RowPlace | null>(null);
  const shownWidth = useRef(0);
  const held = useRef<RowPlace | null>(null);
  const wholeTop = useRef<{ key: string; into: number } | null>(null);
  const wholeAt = useRef<{ top: typeof wholeTop.current; stuck: boolean } | null>(null);
  const wasNarrowed = useRef(false);
  const [reveal, setReveal] = useState<{ key: string }>();
  const handled = useRef<typeof reveal>(undefined);
  const [lit, setLit] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the view changes
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    held.current = null;
    if (reveal && handled.current !== reveal) {
      handled.current = reveal;
      wholeAt.current = null;
      wasNarrowed.current = false;
      stuck.current = false;
      const index = rows.findIndex((row) => row.key === reveal.key);
      if (index >= 0) virtualizer.scrollToIndex(index, { align: "center" });
      el.focus({ preventScroll: true });
      return;
    }
    if (narrowed) {
      if (!wasNarrowed.current) wholeAt.current = { top: wholeTop.current, stuck: stuck.current };
      wasNarrowed.current = true;
      if (!(live && stuck.current)) {
        stuck.current = false;
        el.scrollTop = 0;
      }
      return;
    }
    if (!wasNarrowed.current) return;
    wasNarrowed.current = false;
    const at = wholeAt.current;
    wholeAt.current = null;
    if (!at) return;
    stuck.current = at.stuck;
    if (at.stuck) return;
    const { top } = at;
    const row = top && virtualizer.measurementsCache[rows.findIndex((r) => r.key === top.key)];
    el.scrollTop = row && top ? row.start + top.into : 0;
  }, [viewKey, reveal]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    shownWidth.current = el.clientWidth;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      held.current = null;
    };
    const observer = new ResizeObserver(() => {
      const width = el.clientWidth;
      if (width === 0 || width === shownWidth.current) return;
      shownWidth.current = width;
      held.current = shownTop.current;
      clearTimeout(timer);
      timer = setTimeout(release, REWRAP_MS);
    });
    observer.observe(el);
    el.addEventListener("wheel", release, { passive: true });
    el.addEventListener("pointerdown", release);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      el.removeEventListener("wheel", release);
      el.removeEventListener("pointerdown", release);
    };
  }, [scroller]);

  const total = virtualizer.getTotalSize();
  // biome-ignore lint/correctness/useExhaustiveDependencies: new rows and their sizes move the end
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (stuck.current) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    const at = held.current;
    const row = at && virtualizer.measurementsCache[rows.findIndex((r) => r.key === at.key)];
    if (at && row) el.scrollTop = row.start + at.passed * row.size;
  }, [total, rows]);

  useEffect(() => {
    if (lit === null) return;
    const timer = setTimeout(() => setLit(null), LIT_MS);
    return () => clearTimeout(timer);
  }, [lit]);
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.clientWidth === 0 || el.clientWidth !== shownWidth.current || held.current) return;
    stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < STUCK_PX;
    const top = virtualizer.getVirtualItems().find((item) => item.end > el.scrollTop);
    shownTop.current = top
      ? { key: String(top.key), passed: (el.scrollTop - top.start) / Math.max(1, top.size) }
      : null;
    if (!narrowed) {
      wholeTop.current = top ? { key: String(top.key), into: el.scrollTop - top.start } : null;
    }
  };
  return { setReveal, lit, setLit, total, onScroll };
}
