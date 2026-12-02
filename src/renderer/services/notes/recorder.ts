import i18next from "i18next";
import { create } from "zustand";
import {
  movedLines,
  numberSpeakers,
  type ParticipantCount,
  peopleIn,
  type SpeakerMoveScope,
  speakerKey,
  type TranscriptLine,
  type TranscriptRecording,
  takeFile,
} from "../../../shared/notes/transcript";
import { VOICE_NAME_LINE_MS } from "../../../shared/notes/voice-names";
import type { VoiceSample } from "../../../shared/notes/voices";
import {
  VOICE_CLOSE_SIGNED_OUT,
  type VoiceEvent,
  type VoiceFailure,
} from "../../../shared/remote/voice";
import { showToast } from "../../components/ui/toast";
import { ipcCallResult, ipcListen } from "../../ipc/client";
import { useNotificationsStore } from "../../state/stores/notifications";
import { reportError } from "../recent-errors/report";
import { voiceAvailability, voiceAvailabilityNow } from "../voice/availability";
import { type Capture, CaptureError, openMicrophone, startCapture } from "../voice/capture";
import { tellFailure } from "../voice/dictation";
import { notesApi } from "./api";
import { runSecondPass } from "./second-pass";
import {
  flushTranscript,
  loadTranscript,
  transcriptKey,
  updateRecording,
  updateTranscript,
  useTranscriptsStore,
} from "./transcripts";
import { clearVoiceSuggestions, type RecordingRef, refreshVoiceSuggestions } from "./voice-memory";
import { VOICE_PRINT_RATE, VoiceTracker, voicePrintAvailable } from "./voice-print";

export const AUDIO_SLICE_MS = 3000;
export const AUDIO_BITS_PER_SECOND = 32_000;
export const TAKE_END_TIMEOUT_MS = 10_000;
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000] as const;
export const RECONNECT_TELL_MS = 30_000;
export const DROPPED_TAKE_MAX_MS = 110_000;

export function reconnectDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  return RECONNECT_DELAYS_MS[Math.min(failures, RECONNECT_DELAYS_MS.length) - 1] ?? 0;
}

export type RecorderPhase = "idle" | "starting" | "recording" | "pausing" | "paused" | "stopping";

interface RecorderState {
  phase: RecorderPhase;
  workspaceId: string | null;
  noteId: string | null;
  recordingId: string | null;
  baseMs: number;
  takeSince: number | null;
  partial: { speaker: string; text: string } | null;
  undecided: readonly number[];
  level: number;
  reconnecting: boolean;
}

const VOICE_NAME_SCAN_INTERVAL_MS = 3000;

const IDLE: RecorderState = {
  phase: "idle",
  workspaceId: null,
  noteId: null,
  recordingId: null,
  baseMs: 0,
  takeSince: null,
  partial: null,
  undecided: [],
  level: 0,
  reconnecting: false,
};

export const useRecorderStore = create<RecorderState>(() => IDLE);

export function recorderElapsedMs(s: RecorderState, now = Date.now()): number {
  return s.baseMs + (s.takeSince ? now - s.takeSince : 0);
}

type Ending = "pause" | "stop" | "chain";

type TakeFailure = VoiceFailure | CaptureError["reason"] | "dropped" | "gone";

const RETRIED_FAILURES: ReadonlySet<TakeFailure> = new Set<TakeFailure>([
  "network",
  "failed",
  "busy",
  "rate-limited",
  "in-use",
  "unavailable",
  "response-too-large",
  "dropped",
]);

interface Reconnect {
  since: number;
  failures: number;
  attempting: boolean;
  told: boolean;
  ending: "pause" | "stop" | null;
  timer?: ReturnType<typeof setTimeout>;
  splitTimer?: ReturnType<typeof setTimeout>;
}

interface StartingVoice {
  id: string | null;
  closed: Map<string, number>;
}

interface Active {
  workspaceId: string;
  noteId: string;
  recordingId: string;
  language: string;
  participantCount: ParticipantCount;
  take: number;
  stream: MediaStream | null;
  capture: Capture | null;
  media: MediaRecorder | null;
  sessionId: string | null;
  startingVoice: StartingVoice | null;
  offsetMs: number;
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

let active: Active | null = null;
let unlisten: (() => void) | undefined;

const t = (key: string, options?: Record<string, unknown>) =>
  i18next.t(`notes:recorder.${key}`, options ?? {});

export function newRecordingId(now = Date.now()): string {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `r${now.toString(36)}${hex}`;
}

function set(state: Partial<RecorderState>): void {
  useRecorderStore.setState(state);
}

function listen(): void {
  unlisten ??= ipcListen("remote", "voiceEvent", onEvent);
}

function stopListening(): void {
  unlisten?.();
  unlisten = undefined;
}

function update(change: (r: TranscriptRecording) => TranscriptRecording): void {
  const a = active;
  if (a) updateRecording(a.workspaceId, a.noteId, a.recordingId, change);
}

function setTake(
  change: (take: TranscriptRecording["takes"][number]) => TranscriptRecording["takes"][number],
): void {
  const a = active;
  if (!a) return;
  const index = a.take;
  update((r) => ({ ...r, takes: r.takes.map((tk, i) => (i === index ? change(tk) : tk)) }));
}

function recordingOf(a: Active): TranscriptRecording | undefined {
  return useTranscriptsStore
    .getState()
    .byNote[transcriptKey(a.workspaceId, a.noteId)]?.recordings.find((r) => r.id === a.recordingId);
}

function keysOf(a: Active): string[] {
  const r = recordingOf(a);
  if (!r) return [];
  const voices = a.voices;
  const lines = voices ? r.lines.filter((l) => !voices.undecided(l.startMs)) : r.lines;
  return [...lines.map((l) => l.speaker), ...Object.keys(r.speakers)];
}

function voiceOfLabel(a: Active, label: string, line?: { at: number; ms: number }): string {
  if (a.voices) return a.voices.provisional(label, keysOf(a), line);
  const key = speakerKey(a.take, label);
  return a.serverMerges.get(key) ?? key;
}

function regrouped(a: Active, keys: ReadonlyMap<number, string>): boolean {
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
  const a = active;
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

function refreshLiveNames(a: Active, at: number, force = false): void {
  if (active !== a || !a.audioSaved || !a.voices) return;
  if (!force && at - a.lastVoiceNameScan < VOICE_NAME_SCAN_INTERVAL_MS) return;
  a.lastVoiceNameScan = at;
  void refreshVoiceSuggestions(a, a.voices.nameSamples(), true);
}

function onEvent({ id, event }: VoiceEvent): void {
  const a = active;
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
          if (active !== a) return;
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
            if (active !== a) return;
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

export async function startRecording(
  workspaceId: string,
  noteId: string,
  language: string,
  participantCount: ParticipantCount = "auto",
): Promise<void> {
  const a = active;
  if (a) {
    if (
      a.workspaceId === workspaceId &&
      a.noteId === noteId &&
      useRecorderStore.getState().phase === "paused"
    )
      await resumeRecording();
    return;
  }
  listen();
  const recordingId = newRecordingId();
  const mine: Active = {
    workspaceId,
    noteId,
    recordingId,
    language,
    participantCount,
    take: -1,
    stream: null,
    capture: null,
    media: null,
    sessionId: null,
    startingVoice: null,
    offsetMs: 0,
    takeSince: 0,
    takeLengthMs: null,
    ending: null,
    writes: Promise.resolve(),
    mediaDone: Promise.resolve(),
    audioSaved: false,
    lastVoiceNameScan: Number.NEGATIVE_INFINITY,
    voicePrint: voicePrintAvailable(),
    voices: null,
    serverMerges: new Map(),
    reconnect: null,
  };
  active = mine;
  set({ ...IDLE, phase: "starting", workspaceId, noteId, recordingId });
  await loadTranscript(workspaceId, noteId);
  if (active !== mine) return;
  updateTranscript(workspaceId, noteId, (file) => ({
    ...file,
    recordings: [
      ...file.recordings,
      {
        id: recordingId,
        startedAt: Date.now(),
        language,
        participantCount: "auto",
        takes: [],
        speakers: {},
        lines: [],
      },
    ],
  }));
  const failure = await startTake(mine);
  if (failure && active === mine) {
    failedTake(mine, failure);
    updateTranscript(workspaceId, noteId, (file) => ({
      ...file,
      recordings: file.recordings.filter((r) => r.id !== recordingId),
    }));
    void flushTranscript(workspaceId, noteId);
    active = null;
    stopListening();
    set(IDLE);
  }
}

export async function resumeRecording(): Promise<void> {
  const a = active;
  if (!a || useRecorderStore.getState().phase !== "paused") return;
  set({ phase: "starting" });
  const failure = await startTake(a);
  if (failure && active === a) {
    failedTake(a, failure);
    if (active === a) set({ phase: "paused" });
  }
}

async function startTake(a: Active): Promise<TakeFailure | null> {
  let availability = voiceAvailability();
  if (availability === "unknown") availability = await voiceAvailabilityNow();
  if (active !== a) return "gone";
  if (availability === "signed-out" || availability === "unavailable") return availability;

  if (!a.stream) {
    const access = await ipcCallResult("remote", "voiceMicrophone", undefined);
    if (active !== a) return "gone";
    if (!access.ok || access.value === "denied") return "denied";
    try {
      const stream = await openMicrophone();
      if (active !== a) {
        for (const track of stream.getTracks()) track.stop();
        return "gone";
      }
      a.stream = stream;
    } catch (error) {
      if (active !== a) return "gone";
      return error instanceof CaptureError ? error.reason : "failed";
    }
  }
  const starting: StartingVoice = { id: null, closed: new Map() };
  a.startingVoice = starting;
  try {
    return await startVoiceTake(a, a.stream, starting);
  } finally {
    a.startingVoice = null;
  }
}

async function startVoiceTake(
  a: Active,
  stream: MediaStream,
  starting: StartingVoice,
): Promise<TakeFailure | null> {
  const started = await ipcCallResult("remote", "voiceStart", {
    language: a.language,
    purpose: "note",
  });
  if (active !== a) {
    if (started.ok && started.value.status === "ready")
      void ipcCallResult("remote", "voiceCancel", { id: started.value.id });
    return "gone";
  }
  if (!started.ok) return "failed";
  if (started.value.status === "failed") return started.value.reason;
  const { id, sampleRate, transcribeToken } = started.value;
  starting.id = id;
  function closedFailure(): TakeFailure | null {
    if (active !== a) return "gone";
    const code = starting.closed.get(id);
    if (code === undefined) return null;
    return code === VOICE_CLOSE_SIGNED_OUT ? "signed-out" : "dropped";
  }
  let failure = closedFailure();
  if (failure) return failure;
  const usePrints = a.take === -1 && sampleRate === VOICE_PRINT_RATE && (await a.voicePrint);
  failure = closedFailure();
  if (failure) return failure;
  if (usePrints) {
    const count = a.participantCount;
    a.voices = new VoiceTracker(typeof count === "number" ? count : undefined);
    update((r) => ({ ...r, voicePrint: true, participantCount: count }));
  }
  const voices = a.voices;
  voices?.startTake();
  try {
    const capture = await startCapture(
      stream,
      sampleRate,
      (audio) => {
        if (active === a && !starting.closed.has(id))
          void ipcCallResult("remote", "voiceAudio", { id, audio });
      },
      { keepStream: true, ...(voices ? { onSamples: (s: Float32Array) => voices.hear(s) } : {}) },
    );
    failure = closedFailure();
    if (failure) {
      capture.stop();
      return failure;
    }
    a.capture = capture;
  } catch (error) {
    failure = closedFailure();
    if (failure) return failure;
    void ipcCallResult("remote", "voiceCancel", { id });
    return error instanceof CaptureError ? error.reason : "failed";
  }
  const now = Date.now();
  const resumedAt = a.reconnect ? closeDroppedTake(a, now) : null;
  a.take += 1;
  a.sessionId = id;
  a.ending = null;
  a.offsetMs = a.take === 0 ? 0 : (resumedAt ?? useRecorderStore.getState().baseMs);
  a.takeSince = now;
  a.takeLengthMs = null;
  const file = takeFile(a.recordingId, a.take);
  a.media = recordAudio(a, stream, file);
  update((r) => ({
    ...r,
    takes: [
      ...r.takes,
      {
        file,
        offsetMs: a.offsetMs,
        seconds: 0,
        pass: "none",
        ...(transcribeToken ? { token: transcribeToken } : {}),
      },
    ],
  }));
  a.levelTimer = setInterval(() => {
    if (active === a && a.capture) set({ level: a.capture.level() });
  }, 100);
  set({
    phase: "recording",
    baseMs: a.offsetMs,
    takeSince: a.takeSince,
    partial: null,
    reconnecting: false,
  });
  return null;
}

function tellTakeFailure(failure: Exclude<TakeFailure, "gone">): void {
  if (failure === "dropped") showToast({ kind: "error", message: t("failure.dropped") });
  else tellFailure(failure, "note");
}

function failedTake(a: Active, failure: TakeFailure): void {
  if (failure === "gone") return;
  releaseMicrophone(a);
  tellTakeFailure(failure);
  if (failure === "signed-out" && a.take >= 0) void finishRecording(a, false);
}

async function dropped(a: Active): Promise<void> {
  a.sessionId = null;
  clearTimeout(a.endTimer);
  a.capture?.stop();
  a.capture = null;
  clearInterval(a.levelTimer);
  const r: Reconnect = {
    since: Date.now(),
    failures: 0,
    attempting: false,
    told: false,
    ending: null,
  };
  a.reconnect = r;
  r.splitTimer = setTimeout(() => splitDroppedTake(a, r), DROPPED_TAKE_MAX_MS);
  set({ partial: null, level: 0, reconnecting: true });
  if (a.voices) {
    await a.voices.settled();
    if (active !== a || a.reconnect !== r) return;
    if (regrouped(a, a.voices.regroup(recordingOf(a)?.speakers ?? {}, true)))
      clearVoiceSuggestions(a);
  }
  await reconnect(a, r);
}

async function reconnect(a: Active, r: Reconnect): Promise<void> {
  if (active !== a || a.reconnect !== r || r.ending) return;
  r.attempting = true;
  const failure = await startTake(a);
  r.attempting = false;
  if (active !== a || a.reconnect !== r) return;
  if (!failure) {
    a.reconnect = null;
    clearTimeout(r.splitTimer);
    reportError(
      "voice",
      ["note", "reconnected"],
      undefined,
      `after ${r.failures} failed attempts in ${Math.round((Date.now() - r.since) / 1000)} s`,
    );
    if (r.told) showToast({ kind: "info", message: t("reconnect.back") });
    if (r.ending) endTake(r.ending);
    return;
  }
  if (failure === "gone") return;
  reportError("voice", ["note", "reconnect", failure]);
  if (r.ending) {
    await settleDropped(a, r.ending);
    return;
  }
  if (!RETRIED_FAILURES.has(failure)) {
    tellTakeFailure(failure);
    await settleDropped(a, "stop", failure === "signed-out");
    return;
  }
  r.failures += 1;
  if (!r.told && Date.now() - r.since >= RECONNECT_TELL_MS) {
    r.told = true;
    tellReconnecting();
  }
  r.timer = setTimeout(() => void reconnect(a, r), reconnectDelayMs(r.failures));
}

function tellReconnecting(): void {
  const message = t("reconnect.slow");
  showToast({ kind: "error", message });
  if (typeof Notification === "undefined" || !useNotificationsStore.getState().osEnabled) return;
  if (typeof document !== "undefined" && document.hasFocus()) return;
  try {
    const notice = new Notification(t("reconnect.title"), { body: message });
    notice.onclick = () => window.focus();
  } catch {}
}

function splitDroppedTake(a: Active, r: Reconnect): void {
  if (active !== a || a.reconnect !== r || r.ending) return;
  const now = Date.now();
  const at = closeDroppedTake(a, now);
  a.take += 1;
  a.offsetMs = at;
  a.takeSince = now;
  a.takeLengthMs = null;
  const file = takeFile(a.recordingId, a.take);
  a.media = a.stream ? recordAudio(a, a.stream, file) : null;
  update((rec) => ({
    ...rec,
    takes: [...rec.takes, { file, offsetMs: at, seconds: 0, pass: "none" }],
  }));
  set({ baseMs: at, takeSince: now });
}

function closeDroppedTake(a: Active, now: number): number {
  const elapsed = Math.max(0, now - a.takeSince);
  a.takeLengthMs = elapsed;
  setTake((tk) => ({ ...tk, seconds: Math.max(tk.seconds, elapsed / 1000) }));
  if (a.media && a.media.state !== "inactive") a.media.stop();
  return a.offsetMs + elapsed;
}

function endReconnect(a: Active, r: Reconnect, ending: "pause" | "stop"): void {
  r.ending = ending;
  clearTimeout(r.timer);
  clearTimeout(r.splitTimer);
  if (r.attempting) set({ phase: ending === "pause" ? "pausing" : "stopping" });
  else void settleDropped(a, ending);
}

async function settleDropped(
  a: Active,
  ending: "pause" | "stop",
  signedOut = false,
): Promise<void> {
  clearTimeout(a.reconnect?.timer);
  clearTimeout(a.reconnect?.splitTimer);
  a.reconnect = null;
  const baseMs = closeDroppedTake(a, Date.now());
  releaseMicrophone(a);
  set({
    phase: ending === "pause" ? "pausing" : "stopping",
    reconnecting: false,
    baseMs,
    takeSince: null,
    partial: null,
    level: 0,
  });
  await a.mediaDone;
  await a.writes;
  a.media = null;
  if (active !== a) return;
  if (ending === "pause") {
    set({ phase: "paused" });
    await flushTranscript(a.workspaceId, a.noteId, true);
    return;
  }
  await finishRecording(a, !signedOut);
}

function recordAudio(a: Active, stream: MediaStream, file: string): MediaRecorder | null {
  const type = "audio/webm;codecs=opus";
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported(type)) return null;
  const media = new MediaRecorder(stream, {
    mimeType: type,
    audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
  });
  const { workspaceId, noteId } = a;
  let failed = false;
  media.ondataavailable = (e) => {
    if (!e.data.size) return;
    const piece = e.data;
    a.writes = a.writes.then(async () => {
      try {
        await notesApi.appendAudio(
          workspaceId,
          noteId,
          file,
          new Uint8Array(await piece.arrayBuffer()),
        );
        a.audioSaved = true;
      } catch (error) {
        console.warn("[notes] recording not written", error);
        if (!failed) showToast({ kind: "error", message: t("failure.write") });
        failed = true;
      }
    });
  };
  a.mediaDone = new Promise((resolve) => {
    media.onstop = () => resolve();
    media.onerror = () => resolve();
  });
  media.start(AUDIO_SLICE_MS);
  return media;
}

function endTake(ending: Ending): void {
  const a = active;
  if (!a?.sessionId || a.ending) return;
  endTakeAudio(a, ending);
  const id = a.sessionId;
  void ipcCallResult("remote", "voiceStop", { id });
  a.endTimer = setTimeout(() => {
    if (active === a && a.sessionId === id) {
      void ipcCallResult("remote", "voiceCancel", { id });
      void finishTake(a);
    }
  }, TAKE_END_TIMEOUT_MS);
}

function endTakeAudio(a: Active, ending: Ending): void {
  a.ending = ending;
  const elapsed = Math.max(0, Date.now() - a.takeSince);
  a.takeLengthMs = elapsed;
  stopCapture(a);
  if (ending !== "chain") releaseMicrophone(a);
  setTake((tk) => ({ ...tk, seconds: Math.max(tk.seconds, elapsed / 1000) }));
  set({
    phase: ending === "chain" ? "starting" : ending === "pause" ? "pausing" : "stopping",
    baseMs: a.offsetMs + elapsed,
    takeSince: null,
    level: 0,
  });
}

function stopCapture(a: Active): void {
  a.capture?.stop();
  a.capture = null;
  clearInterval(a.levelTimer);
  if (a.media && a.media.state !== "inactive") a.media.stop();
}

function releaseMicrophone(a: Active): void {
  for (const track of a.stream?.getTracks() ?? []) track.stop();
  a.stream = null;
}

async function finishTake(a: Active, signedOut = false): Promise<void> {
  if (!a.sessionId) return;
  a.sessionId = null;
  clearTimeout(a.endTimer);
  const ending = signedOut ? "stop" : (a.ending ?? "pause");
  if (!a.ending) endTakeAudio(a, ending);
  else if (signedOut) {
    releaseMicrophone(a);
    set({ phase: "stopping" });
  }
  const baseMs = a.offsetMs + (a.takeLengthMs ?? 0);
  await a.mediaDone;
  await a.writes;
  a.media = null;
  if (active !== a) return;
  if (a.voices) {
    await a.voices.settled();
    if (active !== a) return;
    if (regrouped(a, a.voices.regroup(recordingOf(a)?.speakers ?? {}, true)))
      clearVoiceSuggestions(a);
  }
  if (ending !== "stop") refreshLiveNames(a, baseMs, true);
  if (ending === "chain") {
    set({ partial: null });
    const failure = await startTake(a);
    if (failure && active === a) {
      failedTake(a, failure);
      if (active === a) set({ phase: "paused", level: 0 });
    }
    return;
  }
  if (ending === "pause") {
    set({ phase: "paused", baseMs, takeSince: null, partial: null, level: 0 });
    await flushTranscript(a.workspaceId, a.noteId, true);
    return;
  }
  await finishRecording(a, !signedOut);
}

async function finishRecording(a: Active, secondPass = true): Promise<void> {
  updateRecording(a.workspaceId, a.noteId, a.recordingId, numberSpeakers);
  active = null;
  stopListening();
  set(IDLE);
  await flushTranscript(a.workspaceId, a.noteId, true);
  const file = await loadTranscript(a.workspaceId, a.noteId);
  const recording = file.recordings.find((r) => r.id === a.recordingId);
  if (!recording) return;
  if (a.audioSaved && a.voices) await refreshVoiceSuggestions(a, a.voices.nameSamples());
  void runSecondPass(
    a.workspaceId,
    a.noteId,
    a.recordingId,
    secondPass && peopleIn(recording) >= 2,
  );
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
    active?.recordingId === recordingId &&
    active.workspaceId === workspaceId &&
    active.noteId === noteId
      ? active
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
  const partial = useRecorderStore.getState().partial;
  if (partial && merged.has(partial.speaker)) set({ partial: { ...partial, speaker: to } });
  if (a.voices) {
    regrouped(a, a.voices.pin(moved, to, recordingOf(a)?.speakers ?? {}, merged));
    refreshLiveNames(a, a.lastVoiceNameScan, true);
  } else if (merged.size) {
    for (const [label, key] of a.serverMerges) if (merged.has(key)) a.serverMerges.set(label, to);
    for (const key of merged) if (!a.serverMerges.has(key)) a.serverMerges.set(key, to);
  }
}

export function pauseRecording(): void {
  if (useRecorderStore.getState().phase !== "recording") return;
  const a = active;
  if (a?.reconnect) endReconnect(a, a.reconnect, "pause");
  else endTake("pause");
}

export function stopRecording(): void {
  const a = active;
  if (!a) return;
  const phase = useRecorderStore.getState().phase;
  if (phase === "recording") {
    if (a.reconnect) endReconnect(a, a.reconnect, "stop");
    else endTake("stop");
  } else if (phase === "paused") void finishRecording(a);
}

export function dropRecording(workspaceId: string, noteId: string): void {
  const a = active;
  if (!a || a.workspaceId !== workspaceId || a.noteId !== noteId) return;
  active = null;
  stopListening();
  clearVoiceSuggestions(a);
  const id = a.sessionId ?? a.startingVoice?.id;
  if (id) void ipcCallResult("remote", "voiceCancel", { id });
  stopCapture(a);
  releaseMicrophone(a);
  clearTimeout(a.endTimer);
  clearTimeout(a.reconnect?.timer);
  clearTimeout(a.reconnect?.splitTimer);
  a.reconnect = null;
  set(IDLE);
}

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
