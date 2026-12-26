import { numberSpeakers, type ParticipantCount, takeFile } from "../../../shared/notes/transcript";
import { VOICE_CLOSE_SIGNED_OUT } from "../../../shared/remote/voice";
import { ipcCallResult, ipcListen } from "../../ipc/client";
import { voiceAvailability, voiceAvailabilityNow } from "../voice/availability";
import { CaptureError, openMicrophone, startCapture } from "../voice/capture";
import { MAX_BUFFERED_FRAMES } from "../voice/pcm";
import { NOTHING_HEARD } from "./heard";
import { keepUnfinished, onEvent } from "./recorder-events";
import {
  closeDroppedTake,
  endTakeAudio,
  recordAudio,
  releaseMicrophone,
  stopCapture,
  tellTakeFailure,
} from "./recorder-media";
import { dropped, endReconnect } from "./recorder-reconnect";
import {
  type Active,
  type Ending,
  IDLE,
  live,
  newRecordingId,
  type RecorderPhase,
  recorderElapsedMs,
  recordingOf,
  refreshLiveNames,
  regrouped,
  type StartingVoice,
  set,
  TAKE_END_TIMEOUT_MS,
  type TakeFailure,
  update,
  useRecorderStore,
} from "./recorder-state";
import { oweSummary, summarizeOwed } from "./summary-owed";
import { flushTranscript, loadTranscript, updateRecording, updateTranscript } from "./transcripts";
import { prepareNoteHints } from "./voice-hints";
import { clearVoiceSuggestions, refreshVoiceSuggestions } from "./voice-memory";
import { VOICE_PRINT_RATE, VoiceTracker, voicePrintAvailable } from "./voice-print";

export {
  liveVoiceNameSamples,
  moveLine,
  moveRecordingLines,
  reconnectDelayMs,
  recorderElapsedMs,
  useRecorderStore,
} from "./recorder-state";

const CLOSED_WITHIN_MS = 10_000;

let unlisten: (() => void) | undefined;
let closing = false;

function listen(): void {
  unlisten ??= ipcListen("remote", "voiceEvent", onEvent);
}

function stopListening(): void {
  unlisten?.();
  unlisten = undefined;
}

export async function startRecording(
  workspaceId: string,
  noteId: string,
  language: string,
  participantCount: ParticipantCount = "auto",
  options: { deviceId?: string; memo?: boolean; summarize?: boolean } = {},
): Promise<void> {
  const a = live.active;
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
    deviceId: options.deviceId,
    summaryOnce: options.summarize,
    take: -1,
    stream: null,
    capture: null,
    media: null,
    sessionId: null,
    heard: NOTHING_HEARD,
    startingVoice: null,
    offsetMs: 0,
    replayMs: 0,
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
  live.active = mine;
  void prepareNoteHints(mine, options.memo === true);
  set({ ...IDLE, phase: "starting", workspaceId, noteId, recordingId });
  await loadTranscript(workspaceId, noteId);
  if (live.active !== mine) return;
  updateTranscript(workspaceId, noteId, (file) => ({
    ...file,
    recordings: [
      ...file.recordings,
      {
        id: recordingId,
        startedAt: Date.now(),
        ...(options.memo ? { includeMemo: true } : {}),
        ...(options.summarize === false ? { skipSummary: true } : {}),
        language,
        participantCount: "auto",
        takes: [],
        speakers: {},
        lines: [],
      },
    ],
  }));
  const failure = await startTake(mine);
  if (failure && live.active === mine) {
    failedTake(mine, failure);
    updateTranscript(workspaceId, noteId, (file) => ({
      ...file,
      recordings: file.recordings.filter((r) => r.id !== recordingId),
    }));
    void flushTranscript(workspaceId, noteId);
    live.active = null;
    stopListening();
    set(IDLE);
  }
}

export async function resumeRecording(): Promise<void> {
  const a = live.active;
  if (!a || useRecorderStore.getState().phase !== "paused") return;
  set({ phase: "starting" });
  const failure = await startTake(a);
  if (failure && live.active === a) {
    failedTake(a, failure);
    if (live.active === a) set({ phase: "paused" });
  }
}

export async function startTake(a: Active): Promise<TakeFailure | null> {
  let availability = voiceAvailability();
  if (availability === "unknown") availability = await voiceAvailabilityNow();
  if (live.active !== a) return "gone";
  if (availability === "signed-out" || availability === "unavailable") return availability;

  if (!a.stream) {
    const access = await ipcCallResult("remote", "voiceMicrophone", undefined).catch(() => null);
    if (live.active !== a) return "gone";
    if (!access) return "failed";
    if (!access.ok || access.value === "denied") return "denied";
    try {
      const stream = await openRecordingMicrophone(a);
      if (live.active !== a) {
        for (const track of stream.getTracks()) track.stop();
        return "gone";
      }
      a.stream = stream;
      for (const track of stream.getTracks()) track.onended = () => loseMicrophone(a, stream);
    } catch (error) {
      if (live.active !== a) return "gone";
      return error instanceof CaptureError ? error.reason : "failed";
    }
  }
  const starting: StartingVoice = { startId: crypto.randomUUID(), id: null, closed: new Map() };
  a.startingVoice = starting;
  try {
    return await startVoiceTake(a, a.stream, starting);
  } catch {
    return live.active === a ? "failed" : "gone";
  } finally {
    a.startingVoice = null;
  }
}

async function openRecordingMicrophone(a: Active): Promise<MediaStream> {
  try {
    return await openMicrophone(a.deviceId);
  } catch (error) {
    const gone = error instanceof CaptureError && error.reason === "no-microphone";
    if (!gone || !a.deviceId || a.take < 0) throw error;
    return openMicrophone();
  }
}

function loseMicrophone(a: Active, stream: MediaStream): void {
  if (live.active !== a || a.stream !== stream) return;
  a.capture?.stop();
  a.capture = null;
  clearInterval(a.levelTimer);
  releaseMicrophone(a);
  a.microphoneLost = true;
  if (a.sessionId && !a.reconnect) void ipcCallResult("remote", "voiceCancel", { id: a.sessionId });
}

async function startVoiceTake(
  a: Active,
  stream: MediaStream,
  starting: StartingVoice,
): Promise<TakeFailure | null> {
  const started = await ipcCallResult("remote", "voiceStart", {
    language: a.language,
    purpose: "note",
    ...(a.hints?.length ? { noteTerms: a.hints } : {}),
    startId: starting.startId,
  });
  if (live.active !== a) {
    if (started.ok && started.value.status === "ready")
      void ipcCallResult("remote", "voiceCancel", { id: started.value.id });
    return "gone";
  }
  if (!started.ok) return "failed";
  if (started.value.status === "failed") return started.value.reason;
  const { id, sampleRate } = started.value;
  starting.id = id;
  function closedFailure(): TakeFailure | null {
    if (live.active !== a) return "gone";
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
  if (!a.capture || a.captureRate !== sampleRate) {
    a.capture?.stop();
    a.capture = null;
    if (a.reconnect) a.reconnect.frames.length = 0;
    try {
      const capture = await startCapture(
        stream,
        sampleRate,
        (audio) => {
          if (live.active !== a) return;
          if (a.reconnect) {
            if (a.reconnect.ending) return;
            const frames = a.reconnect.frames;
            frames.push(audio);
            if (frames.length > MAX_BUFFERED_FRAMES) frames.shift();
          } else if (a.sessionId) {
            void ipcCallResult("remote", "voiceAudio", { id: a.sessionId, audio });
          }
        },
        {
          keepStream: true,
          ...(voices
            ? {
                onSamples: (s: Float32Array) => {
                  if (a.sessionId && !a.reconnect) voices.hear(s);
                },
              }
            : {}),
        },
      );
      failure = closedFailure();
      if (failure) {
        capture.stop();
        return failure;
      }
      a.capture = capture;
      a.captureRate = sampleRate;
    } catch (error) {
      failure = closedFailure();
      if (failure) return failure;
      void ipcCallResult("remote", "voiceCancel", { id });
      return error instanceof CaptureError ? error.reason : "failed";
    }
  }
  if (a.stream !== stream) {
    void ipcCallResult("remote", "voiceCancel", { id });
    return a.reconnect ? "dropped" : "no-microphone";
  }
  voices?.startTake();
  const now = Date.now();
  const resumedAt = a.reconnect ? closeDroppedTake(a, now) : null;
  a.take += 1;
  a.sessionId = id;
  a.ending = null;
  a.offsetMs = a.take === 0 ? 0 : (resumedAt ?? useRecorderStore.getState().baseMs);
  a.replayMs = 0;
  for (const audio of a.reconnect?.frames ?? []) {
    if (voices) {
      const pcm = new Int16Array(audio.buffer, audio.byteOffset, audio.byteLength / 2);
      voices.hear(Float32Array.from(pcm, (x) => x / 32768));
    }
    void ipcCallResult("remote", "voiceAudio", { id, audio });
    a.replayMs += (audio.byteLength * 500) / sampleRate;
  }
  a.replayMs = Math.min(a.offsetMs, Math.round(a.replayMs));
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
      },
    ],
  }));
  a.levelTimer = setInterval(() => {
    if (live.active === a && a.capture) set({ level: a.capture.level() });
  }, 100);
  set({
    phase: "recording",
    baseMs: a.offsetMs,
    takeSince: a.takeSince,
    spoken: [],
    reconnecting: false,
  });
  return null;
}

function failedTake(a: Active, failure: TakeFailure): void {
  if (failure === "gone") return;
  releaseMicrophone(a);
  tellTakeFailure(failure);
  if (failure === "signed-out" && a.take >= 0) void finishRecording(a);
}

export function endTake(ending: Ending): void {
  const a = live.active;
  if (!a?.sessionId || a.ending) return;
  endTakeAudio(a, ending);
  endSession(a, a.sessionId);
}

export function endSession(a: Active, id: string): void {
  void ipcCallResult("remote", "voiceStop", { id });
  a.endTimer = setTimeout(() => {
    if (live.active === a && a.sessionId === id) {
      void ipcCallResult("remote", "voiceCancel", { id });
      void (a.reconnect ? dropped(a) : finishTake(a));
    }
  }, TAKE_END_TIMEOUT_MS);
}

export async function finishTake(a: Active, signedOut = false): Promise<void> {
  if (!a.sessionId) return;
  keepUnfinished(a);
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
  if (live.active !== a) return;
  if (a.voices) {
    await a.voices.settled();
    if (live.active !== a) return;
    if (regrouped(a, a.voices.regroup(recordingOf(a)?.speakers ?? {}, true)))
      clearVoiceSuggestions(a);
  }
  if (ending !== "stop") refreshLiveNames(a, baseMs, true);
  if (ending === "pause") {
    set({ phase: "paused", baseMs, takeSince: null, spoken: [], level: 0 });
    await flushTranscript(a.workspaceId, a.noteId, true);
    return;
  }
  await finishRecording(a);
}

export async function finishRecording(a: Active): Promise<void> {
  updateRecording(a.workspaceId, a.noteId, a.recordingId, numberSpeakers);
  live.active = null;
  stopListening();
  const { workspaceId, noteId, recordingId } = a;
  oweSummary({ workspaceId, noteId, recordingId, once: a.summaryOnce === true });
  set(IDLE);
  await flushTranscript(a.workspaceId, a.noteId, true);
  const file = await loadTranscript(a.workspaceId, a.noteId);
  const recording = file.recordings.find((r) => r.id === a.recordingId);
  if (!recording) return;
  if (a.audioSaved && a.voices) await refreshVoiceSuggestions(a, a.voices.nameSamples());
  if (closing) await new Promise((resolve) => setTimeout(resolve, CLOSED_WITHIN_MS));
  await summarizeOwed();
}

export function markRecording() {
  const state = useRecorderStore.getState();
  if (!live.active || state.phase !== "recording") return;
  const at = Math.round(recorderElapsedMs(state, Date.now()));
  update((r) => ({ ...r, highlights: [...(r.highlights ?? []), at] }));
}

export function pauseRecording(): void {
  if (useRecorderStore.getState().phase !== "recording") return;
  const a = live.active;
  if (a?.reconnect) endReconnect(a, a.reconnect, "pause");
  else endTake("pause");
}

export function stopRecording(): void {
  const a = live.active;
  if (!a) return;
  const phase = useRecorderStore.getState().phase;
  if (phase === "recording") {
    if (a.reconnect) endReconnect(a, a.reconnect, "stop");
    else endTake("stop");
  } else if (phase === "paused") void finishRecording(a);
}

export function finishOpenRecording(): Promise<void> {
  closing = true;
  return new Promise<void>((done) => {
    const settle = ({ phase }: { phase: RecorderPhase }) => {
      if (phase === "recording" || phase === "paused") stopRecording();
      if (useRecorderStore.getState().phase !== "idle") return;
      stop();
      done();
    };
    const stop = useRecorderStore.subscribe((state, before) => {
      if (state.phase !== before.phase) settle(state);
    });
    settle(useRecorderStore.getState());
  }).finally(() =>
    setTimeout(() => {
      closing = false;
    }, CLOSED_WITHIN_MS),
  );
}

export function dropRecording(workspaceId: string, noteId: string): void {
  const a = live.active;
  if (!a || a.workspaceId !== workspaceId || a.noteId !== noteId) return;
  live.active = null;
  stopListening();
  clearVoiceSuggestions(a);
  const id = a.sessionId ?? a.startingVoice?.id ?? a.startingVoice?.startId;
  if (id) void ipcCallResult("remote", "voiceCancel", { id });
  stopCapture(a);
  releaseMicrophone(a);
  clearTimeout(a.endTimer);
  clearTimeout(a.reconnect?.timer);
  clearTimeout(a.reconnect?.splitTimer);
  a.reconnect = null;
  set(IDLE);
}
