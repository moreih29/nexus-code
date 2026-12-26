import { create } from "zustand";
import {
  type ParticipantCount,
  peopleIn,
  speakerKey,
  type TranscriptLine,
  type TranscriptRecording,
} from "../../../shared/notes/transcript";
import { movedLines, type SpeakerMoveScope } from "../../../shared/notes/transcript-edits";
import type { VoiceSample } from "../../../shared/notes/voices";
import type { VoiceFailure } from "../../../shared/remote/voice";
import { ipcCallResult } from "../../ipc/client";
import type { Capture, CaptureError } from "../voice/capture";
import { type Heard, type HeardPart, partsOf, renameSpeakers } from "./heard";
import { transcriptKey, updateRecording, useTranscriptsStore } from "./transcripts";
import { clearVoiceSuggestions, type RecordingRef, refreshVoiceSuggestions } from "./voice-memory";
import type { VoiceTracker } from "./voice-print";

export const AUDIO_SLICE_MS = 3000;
export const AUDIO_BITS_PER_SECOND = 32_000;
export const TAKE_END_TIMEOUT_MS = 13_000;
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000] as const;
export const RECONNECT_TELL_MS = 30_000;
export const DROPPED_TAKE_MAX_MS = 110_000;

export function reconnectDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  return RECONNECT_DELAYS_MS[Math.min(failures, RECONNECT_DELAYS_MS.length) - 1] ?? 0;
}

export type RecorderPhase = "idle" | "starting" | "recording" | "pausing" | "paused" | "stopping";

export interface RecorderState {
  audioStatus?: "saved" | "failed" | null;
  phase: RecorderPhase;
  workspaceId: string | null;
  noteId: string | null;
  recordingId: string | null;
  baseMs: number;
  takeSince: number | null;
  spoken: readonly HeardPart[];
  undecided: readonly number[];
  level: number;
  reconnecting: boolean;
}

export const VOICE_NAME_SCAN_INTERVAL_MS = 3000;

export const IDLE: RecorderState = {
  audioStatus: null,
  phase: "idle",
  workspaceId: null,
  noteId: null,
  recordingId: null,
  baseMs: 0,
  takeSince: null,
  spoken: [],
  undecided: [],
  level: 0,
  reconnecting: false,
};

export const useRecorderStore = create<RecorderState>(() => IDLE);

export function recordingInProgress(): "on" | "paused" | undefined {
  const { phase, baseMs } = useRecorderStore.getState();
  if (phase === "idle") return undefined;
  if (phase === "starting") return baseMs > 0 ? "paused" : undefined;
  return phase === "paused" ? "paused" : "on";
}

export function recordsNote(
  s: Pick<RecorderState, "phase" | "workspaceId" | "noteId">,
  workspaceId: string,
  noteId: string,
): boolean {
  return (
    s.phase !== "idle" &&
    s.noteId === noteId &&
    s.workspaceId !== null &&
    transcriptKey(s.workspaceId, noteId) === transcriptKey(workspaceId, noteId)
  );
}

export function recorderElapsedMs(s: RecorderState, now = Date.now()): number {
  return s.baseMs + (s.takeSince ? now - s.takeSince : 0);
}

export type Ending = "pause" | "stop";

export type TakeFailure = VoiceFailure | CaptureError["reason"] | "dropped" | "gone";

export const RETRIED_FAILURES: ReadonlySet<TakeFailure> = new Set<TakeFailure>([
  "network",
  "failed",
  "busy",
  "rate-limited",
  "in-use",
  "unavailable",
  "response-too-large",
  "dropped",
]);

export interface Reconnect {
  frames: Uint8Array[];
  since: number;
  failures: number;
  attempting: boolean;
  told: boolean;
  planned: boolean;
  ending: Ending | null;
  timer?: ReturnType<typeof setTimeout>;
  splitTimer?: ReturnType<typeof setTimeout>;
}

export interface SentFrame {
  at: number;
  audio: Uint8Array;
}

export interface StartingVoice {
  startId: string;
  id: string | null;
  closed: Map<string, number>;
}

export interface Active {
  hints?: string[];
  workspaceId: string;
  noteId: string;
  recordingId: string;
  language: string;
  participantCount: ParticipantCount;
  deviceId?: string;
  summaryOnce?: boolean;
  take: number;
  stream: MediaStream | null;
  microphoneLost?: boolean;
  audioRestartedAt?: number;
  frameAt?: number;
  sent: SentFrame[];
  heardAt: number;
  lastFrames?: Uint8Array[];
  sentLast?: boolean;
  endWhenStarted?: Ending;
  capture: Capture | null;
  media: MediaRecorder | null;
  sessionId: string | null;
  heard: Heard;
  startingVoice: StartingVoice | null;
  offsetMs: number;
  replayMs: number;
  captureRate?: number;
  takeSince: number;
  takeLengthMs: number | null;
  ending: Ending | null;
  writes: Promise<void>;
  mediaDone: Promise<void>;
  audioSaved: boolean;
  lastVoiceNameScan: number;
  endTimer?: ReturnType<typeof setTimeout>;
  levelTimer?: ReturnType<typeof setInterval>;
  voicePrint: Promise<boolean>;
  voices: VoiceTracker | null;
  serverMerges: Map<string, string>;
  reconnect: Reconnect | null;
}

export function newRecordingId(now = Date.now()): string {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `r${now.toString(36)}${hex}`;
}

export function set(state: Partial<RecorderState>): void {
  useRecorderStore.setState(state);
}

export function setHeard(a: Active, heard: Heard): void {
  a.heard = heard;
  set({ spoken: partsOf(heard) });
}

export function update(change: (r: TranscriptRecording) => TranscriptRecording): void {
  const a = live.active;
  if (a) updateRecording(a.workspaceId, a.noteId, a.recordingId, change);
}

export function setTake(
  change: (take: TranscriptRecording["takes"][number]) => TranscriptRecording["takes"][number],
): void {
  const a = live.active;
  if (!a) return;
  const index = a.take;
  update((r) => ({ ...r, takes: r.takes.map((tk, i) => (i === index ? change(tk) : tk)) }));
}

export function recordingOf(a: Active): TranscriptRecording | undefined {
  return useTranscriptsStore
    .getState()
    .byNote[transcriptKey(a.workspaceId, a.noteId)]?.recordings.find((r) => r.id === a.recordingId);
}

export function keysOf(a: Active): string[] {
  const r = recordingOf(a);
  if (!r) return [];
  const voices = a.voices;
  const lines = voices ? r.lines.filter((l) => !voices.undecided(l.startMs)) : r.lines;
  return [...lines.map((l) => l.speaker), ...Object.keys(r.speakers)];
}

export function voiceOfLabel(a: Active, label: string, line?: { at: number; ms: number }): string {
  if (a.voices) return a.voices.provisional(label, keysOf(a), line);
  const key = speakerKey(a.take, a.sentLast ? `${label}0` : label);
  return a.serverMerges.get(key) ?? key;
}

export function regrouped(a: Active, keys: ReadonlyMap<number, string>): boolean {
  let changed = false;
  updateRecording(a.workspaceId, a.noteId, a.recordingId, (r) => {
    const lines = r.lines.map((l) => {
      const key = keys.get(l.startMs);
      if (!key || key === l.speaker || l.pinned) return l;
      changed = true;
      return { ...l, speaker: key };
    });
    return changed ? { ...r, lines } : r;
  });
  return changed;
}

export function liveVoiceNameSamples(ref: RecordingRef): readonly VoiceSample[] | null {
  const a = live.active;
  if (
    !a ||
    a.recordingId !== ref.recordingId ||
    a.workspaceId !== ref.workspaceId ||
    a.noteId !== ref.noteId
  ) {
    return null;
  }
  return a.audioSaved ? (a.voices?.nameSamples() ?? []) : [];
}

export function refreshLiveNames(a: Active, at: number, force = false): void {
  if (live.active !== a || !a.audioSaved || !a.voices) return;
  if (!force && at - a.lastVoiceNameScan < VOICE_NAME_SCAN_INTERVAL_MS) return;
  a.lastVoiceNameScan = at;
  void refreshVoiceSuggestions(a, a.voices.nameSamples(), true);
}

export function moveLine(
  workspaceId: string,
  noteId: string,
  recordingId: string,
  shown: Pick<TranscriptLine, "speaker" | "startMs" | "endMs">,
  to: string,
  scope: SpeakerMoveScope = "line",
): void {
  moveRecordingLines(
    workspaceId,
    noteId,
    recordingId,
    to,
    (r) => movedLines(r, shown, to, scope),
    scope === "all",
  );
}

export function moveRecordingLines(
  workspaceId: string,
  noteId: string,
  recordingId: string,
  to: string,
  move: (recording: TranscriptRecording) => TranscriptRecording,
  merging = false,
): void {
  const a =
    live.active?.recordingId === recordingId &&
    live.active.workspaceId === workspaceId &&
    live.active.noteId === noteId
      ? live.active
      : null;
  let moved: number[] = [];
  let changed = false;
  const ref = { workspaceId, noteId, recordingId };
  const merged = new Set<string>();
  updateRecording(workspaceId, noteId, recordingId, (r) => {
    const next = move(r);
    if (next === r) return r;
    changed = true;
    if (!a) {
      const count = next.participantCount;
      return typeof count === "number"
        ? { ...next, participantCount: Math.min(count, peopleIn(next)) }
        : next;
    }
    const movedLinesNow = r.lines.filter((l, i) => l !== next.lines[i]);
    moved = movedLinesNow.map((l) => l.startMs);
    if (merging) for (const line of movedLinesNow) merged.add(line.speaker);
    return next;
  });
  if (changed) clearVoiceSuggestions(ref);
  if (!a || !moved.length) return;
  if (merged.size) setHeard(a, renameSpeakers(a.heard, merged, to));
  if (a.voices) {
    regrouped(a, a.voices.pin(moved, to, recordingOf(a)?.speakers ?? {}, merged));
    refreshLiveNames(a, a.lastVoiceNameScan, true);
  } else if (merged.size) {
    for (const [label, key] of a.serverMerges) if (merged.has(key)) a.serverMerges.set(label, to);
    for (const key of merged) if (!a.serverMerges.has(key)) a.serverMerges.set(key, to);
  }
}

export const live: { active: Active | null } = { active: null };

let toldRecording = "";
useRecorderStore.subscribe((s) => {
  const on = s.phase === "recording" || s.phase === "paused";
  if (!on && s.phase !== "idle") return;
  const key = on ? `${s.phase}|${s.workspaceId}|${s.noteId}|${s.baseMs}` : "";
  if (key === toldRecording) return;
  toldRecording = key;
  const now =
    on && s.workspaceId && s.noteId
      ? {
          workspaceId: s.workspaceId,
          noteId: s.noteId,
          recordedMs: Math.max(0, Math.round(recorderElapsedMs(s))),
          paused: s.phase === "paused",
        }
      : null;
  void ipcCallResult("notes", "recording", { now });
});

export const useRecordingPaused = (): boolean =>
  useRecorderStore((s) => s.phase === "paused" || s.phase === "pausing");
