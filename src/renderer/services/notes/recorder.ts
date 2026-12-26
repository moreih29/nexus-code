import { numberSpeakers, type ParticipantCount, takeFile } from "../../../shared/notes/transcript";
import { ipcCallResult, ipcListen } from "../../ipc/client";
import { voiceAvailability, voiceAvailabilityNow } from "../voice/availability";
import { CaptureError, startCapture } from "../voice/capture";
import { NOTHING_HEARD } from "./heard";
import { keepUnfinished, onEvent } from "./recorder-events";
import { keepFrame, sendFrames } from "./recorder-frames";
import { sendLast } from "./recorder-last";
import {
  closeDroppedTake,
  endTakeAudio,
  forgetInterruption,
  recordAudio,
  releaseMicrophone,
  stopCapture,
  tellEnded,
  tellTakeFailure,
} from "./recorder-media";
import { acquireMicrophone, watchLevel } from "./recorder-microphone";
import { dropped, endReconnect } from "./recorder-reconnect";
import { openVoice } from "./recorder-session";
import {
  type Active,
  type Ending,
  IDLE,
  live,
  newRecordingId,
  type RecorderPhase,
  recorderElapsedMs,
  recordingOf,
  recordsNote,
  refreshLiveNames,
  regrouped,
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
  recordsNote,
  useRecorderStore,
} from "./recorder-state";

const CLOSED_WITHIN_MS = 10_000;
const VOICES_SETTLE_MS = 8000;

let unlisten: (() => void) | undefined;
let closing = false;

export const isClosing = () => closing;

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
    const state = useRecorderStore.getState();
    if (state.phase === "paused" && recordsNote(state, workspaceId, noteId))
      await resumeRecording();
    return;
  }
  forgetInterruption();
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
    sent: [],
    heardAt: 0,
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
  } else endIfAsked(mine);
}

export async function resumeRecording(): Promise<void> {
  const a = live.active;
  if (!a || useRecorderStore.getState().phase !== "paused") return;
  forgetInterruption();
  set({ phase: "starting" });
  const failure = await startTake(a);
  if (failure && live.active === a) {
    failedTake(a, failure);
    if (live.active !== a) return;
    set({ phase: "paused" });
    if (a.endWhenStarted === "stop") await finishRecording(a);
    a.endWhenStarted = undefined;
  } else endIfAsked(a);
}

export async function startTake(a: Active): Promise<TakeFailure | null> {
  let availability = voiceAvailability();
  if (availability === "unknown") availability = await voiceAvailabilityNow();
  if (live.active !== a) return "gone";
  if (availability === "signed-out" || availability === "unavailable") return availability;

  const microphone = await acquireMicrophone(a);
  if (microphone) return microphone;
  if (!a.stream) return "no-microphone";
  try {
    return await startVoiceTake(a, a.stream);
  } catch {
    return live.active === a ? "failed" : "gone";
  } finally {
    a.startingVoice = null;
  }
}

async function startVoiceTake(a: Active, stream: MediaStream): Promise<TakeFailure | null> {
  const voice = await openVoice(a);
  if (typeof voice === "string") return voice;
  const { id, sampleRate } = voice;
  const usePrints = a.take === -1 && sampleRate === VOICE_PRINT_RATE && (await a.voicePrint);
  let failure = voice.failure();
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
      const capture = await startCapture(stream, sampleRate, (audio) => takeFrame(a, audio), {
        keepStream: true,
        ...(voices
          ? {
              onSamples: (s: Float32Array) => {
                if (a.sessionId && !a.reconnect) voices.hear(s);
              },
            }
          : {}),
      });
      failure = voice.failure();
      if (failure) {
        capture.stop();
        return failure;
      }
      a.capture = capture;
      a.captureRate = sampleRate;
    } catch (error) {
      failure = voice.failure();
      if (failure) return failure;
      void ipcCallResult("remote", "voiceCancel", { id });
      return error instanceof CaptureError ? error.reason : "failed";
    }
  }
  if (a.stream !== stream) {
    a.capture.stop();
    a.capture = null;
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
  a.sent = [];
  a.sentLast = false;
  sendFrames(a, id, a.reconnect?.frames ?? [], sampleRate);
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
  watchLevel(a);
  set({
    phase: "recording",
    baseMs: a.offsetMs,
    takeSince: a.takeSince,
    spoken: [],
    reconnecting: false,
  });
  return null;
}

function takeFrame(a: Active, audio: Uint8Array): void {
  if (live.active !== a) return;
  const at = Date.now();
  a.frameAt = at;
  if (a.reconnect) {
    if (!a.reconnect.ending) keepFrame(a.reconnect.frames, audio);
  } else if (a.sessionId) {
    keepFrame(a.sent, { at, audio });
    void ipcCallResult("remote", "voiceAudio", { id: a.sessionId, audio });
  }
}

function endIfAsked(a: Active): void {
  const ending = a.endWhenStarted;
  a.endWhenStarted = undefined;
  if (ending && live.active === a) endTake(ending);
}

function failedTake(a: Active, failure: TakeFailure): void {
  if (failure === "gone") return;
  releaseMicrophone(a);
  if (failure === "signed-out" && a.take >= 0) {
    tellEnded(failure, "stop");
    void finishRecording(a);
  } else tellTakeFailure(failure);
}

export function endTake(ending: Ending, at?: number): void {
  const a = live.active;
  if (!a?.sessionId || a.ending) return;
  endTakeAudio(a, ending, at);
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
  if (!signedOut && !closing && (await sendLast(a, ending))) return;
  if (live.active !== a) return;
  if (a.voices) {
    await a.voices.settled(VOICES_SETTLE_MS);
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

export function pauseRecording(at?: number): void {
  const { phase } = useRecorderStore.getState();
  const a = live.active;
  if (!a) return;
  if (phase === "starting") a.endWhenStarted ??= "pause";
  if (phase !== "recording") return;
  if (a.reconnect) endReconnect(a, a.reconnect, "pause", at);
  else endTake("pause", at);
}

export function stopRecording(): void {
  const a = live.active;
  if (!a) return;
  const phase = useRecorderStore.getState().phase;
  if (phase === "recording") {
    if (a.reconnect) endReconnect(a, a.reconnect, "stop");
    else endTake("stop");
  } else if (phase === "starting") a.endWhenStarted = "stop";
  else if (phase === "paused") void finishRecording(a);
}

export function endRecording(): Promise<void> {
  return new Promise<void>((done) => {
    const settle = ({ phase }: { phase: RecorderPhase }) => {
      if (phase === "recording" || phase === "paused" || phase === "starting") stopRecording();
      if (useRecorderStore.getState().phase !== "idle") return;
      stop();
      done();
    };
    const stop = useRecorderStore.subscribe((state, before) => {
      if (state.phase !== before.phase) settle(state);
    });
    settle(useRecorderStore.getState());
  });
}

export function finishOpenRecording(): Promise<void> {
  closing = true;
  return endRecording().finally(() =>
    setTimeout(() => {
      closing = false;
    }, CLOSED_WITHIN_MS),
  );
}

export function dropRecording(workspaceId: string, noteId: string): void {
  const a = live.active;
  if (!a || !recordsNote(useRecorderStore.getState(), workspaceId, noteId)) return;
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
