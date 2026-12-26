import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as toasts from "../../../../../src/renderer/components/ui/toast";
import { type ToastInput, watchToasts } from "../../../../../src/renderer/components/ui/toast";
import { notesApi } from "../../../../../src/renderer/services/notes/api";
import {
  dropRecording,
  pauseRecording,
  resumeRecording,
  startRecording,
  stopRecording,
  useRecorderStore,
} from "../../../../../src/renderer/services/notes/recorder";
import {
  finishRecordingIn,
  watchRecordingInterruptions,
} from "../../../../../src/renderer/services/notes/recorder-interruptions";
import { SILENT_AFTER_MS } from "../../../../../src/renderer/services/notes/recorder-microphone";
import {
  live,
  recordingInProgress,
  recordsNote,
} from "../../../../../src/renderer/services/notes/recorder-state";
import {
  flushPendingTranscripts,
  removeRecording as removeStoredRecording,
  useTranscriptsStore,
} from "../../../../../src/renderer/services/notes/transcripts";
import { voiceAvailabilityNow } from "../../../../../src/renderer/services/voice/availability";
import * as capture from "../../../../../src/renderer/services/voice/capture";
import { startNoteRemovalListener } from "../../../../../src/renderer/state/note-removal";
import { useWorkspacesStore } from "../../../../../src/renderer/state/stores/workspaces";
import type { TranscriptFile } from "../../../../../src/shared/notes/transcript";
import type { VoiceEvent, VoiceStartResult } from "../../../../../src/shared/remote/voice";
import type { NoteChanged } from "../../../../../src/shared/types/notes";
import { useMemoryLocalStorage } from "../../../../helpers/memory-local-storage";

let previousWindow: typeof window;
let originalNotes: typeof notesApi;
const workspaceId = crypto.randomUUID();
const noteId = "recording-note";
const key = `${workspaceId}/${noteId}`;
const empty: TranscriptFile = { version: 1, recordings: [] };
const calls: string[] = [];
let voiceEvent: ((payload: VoiceEvent) => void) | undefined;
let startVoice: () => VoiceStartResult | Promise<VoiceStartResult>;
let sleeping: ((payload: { at: number }) => void) | undefined;
let noteChanged: ((payload: NoteChanged) => void) | undefined;
const ready: VoiceStartResult = {
  status: "ready",
  id: "voice-1",
  sampleRate: 24000,
  maxSeconds: 60,
};

let restoreStorage = () => {};

beforeEach(async () => {
  ({ restore: restoreStorage } = useMemoryLocalStorage());
  previousWindow = globalThis.window;
  calls.length = 0;
  startVoice = () => ready;
  originalNotes = { ...notesApi };
  notesApi.readTranscript = async () => empty;
  notesApi.saveTranscript = async () => {};
  notesApi.voicePrint = async () => null;
  globalThis.window = {
    ipc: {
      async call(_channel: string, method: string) {
        calls.push(method);
        if (method === "account") return { status: "signed-in" };
        if (method === "serverInfo") return { voice: true };
        if (method === "voiceMicrophone") return "granted";
        if (method === "voiceStart") return startVoice();
      },
      listen(channel: string, name: string, listener: (payload: never) => void) {
        if (channel === "remote" && name === "voiceEvent")
          voiceEvent = listener as typeof voiceEvent;
        if (name === "sleeping") sleeping = listener as typeof sleeping;
        if (channel === "notes" && name === "changed") noteChanged = listener as typeof noteChanged;
        return () => {};
      },
    },
  } as unknown as typeof window;
  expect(await voiceAvailabilityNow()).toBe("ready");
  calls.length = 0;
});

afterEach(() => {
  dropRecording(workspaceId, noteId);
  const removeListener = startNoteRemovalListener();
  noteChanged?.({ change: "removed", locationKey: "local:/notes", workspaceIds: [workspaceId] });
  removeListener();
  Object.assign(notesApi, originalNotes);
  globalThis.window = previousWindow;
  restoreStorage();
});

function mockHardware() {
  const stopTrack = mock(() => {});
  const stopCapture = mock(() => {});
  const track: { stop: () => void; onended?: () => void } = { stop: stopTrack };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const running = { level: () => 0, stop: stopCapture };
  const open = spyOn(capture, "openMicrophone").mockResolvedValue(stream);
  const start = spyOn(capture, "startCapture").mockResolvedValue(running);
  return {
    track,
    stopTrack,
    stopCapture,
    stream,
    running,
    open,
    start,
    restore() {
      open.mockRestore();
      start.mockRestore();
    },
  };
}

class FakeMediaRecorder {
  static made: FakeMediaRecorder[] = [];
  static isTypeSupported() {
    return true;
  }
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly stream: MediaStream) {
    FakeMediaRecorder.made.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
}

function withMediaRecorder() {
  const previous = globalThis.MediaRecorder;
  FakeMediaRecorder.made = [];
  globalThis.MediaRecorder = FakeMediaRecorder as unknown as typeof MediaRecorder;
  return () => {
    globalThis.MediaRecorder = previous;
  };
}

function quickTimers(callee = "reconnect(") {
  const delays: number[] = [];
  const original = globalThis.setTimeout;
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    ms?: number,
  ) => {
    if (!String(run).includes(callee)) return original(run, ms);
    delays.push(ms ?? 0);
    return original(run, 0);
  }) as typeof setTimeout);
  return { delays, restore: () => spy.mockRestore() };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 500 && !check(); i++) await Bun.sleep(1);
  expect(check()).toBe(true);
}

const say = (event: VoiceEvent["event"], id = "voice-1") => voiceEvent?.({ id, event });
const phase = () => useRecorderStore.getState().phase;
const alerts = () => calls.filter((call) => call === "recordingAlert").length;
const frame = () => new Uint8Array(4800);
const offline: VoiceStartResult = { status: "failed", reason: "network", message: "offline" };

const takesOf = () => useTranscriptsStore.getState().byNote[key]?.recordings[0]?.takes ?? [];

const streamOf = () => {
  const track: { stop: () => void; onended?: () => void; readyState: string } = {
    stop() {
      track.readyState = "ended";
    },
    readyState: "live",
  };
  return { track, stream: { getTracks: () => [track] } as unknown as MediaStream };
};
const linesOf = () =>
  useTranscriptsStore
    .getState()
    .byNote[key]?.recordings.at(-1)
    ?.lines.map((l) => l.text);

let hardware: ReturnType<typeof mockHardware>;
let restoreMedia = () => {};
let told: ToastInput[] = [];
let unwatch = () => {};

beforeEach(() => {
  hardware = mockHardware();
  restoreMedia = withMediaRecorder();
  told = [];
  unwatch = watchToasts((toast) => told.push(toast));
});

afterEach(() => {
  unwatch();
  restoreMedia();
  hardware.restore();
});

test("words being checked are kept when the connection drops, also without a full stop", async () => {
  await startRecording(workspaceId, noteId, "ko");
  say({ t: "partial", text: "그래서 저는 다음 주에", speaker: "1" });
  say({ t: "partial", text: "네 맞아요", speaker: "2" });
  say({ t: "closed", code: 1006 });
  expect(linesOf()).toEqual(["그래서 저는 다음 주에", "네 맞아요"]);
});

test("a new microphone is saved to a file at once, while the server is still away", async () => {
  const timers = quickTimers();
  const old = streamOf();
  const next = streamOf();
  try {
    hardware.open.mockResolvedValueOnce(old.stream);
    await startRecording(workspaceId, noteId, "en");
    startVoice = () => offline;
    hardware.open.mockResolvedValue(next.stream);
    old.track.onended?.();
    say({ t: "closed", code: 1000 });
    await until(() => timers.delays.length > 0);
    const onNew = FakeMediaRecorder.made.filter((media) => media.stream === next.stream);
    expect(onNew.map((media) => media.state)).toEqual(["recording"]);
    expect(takesOf()).toHaveLength(2);
  } finally {
    timers.restore();
  }
});

test.each([
  "reconnecting",
  "resuming",
] as const)("a microphone lost while %s is not listened to afterwards", async (when) => {
  const timers = quickTimers();
  const [first, second, third] = [streamOf(), streamOf(), streamOf()];
  const listened: MediaStream[] = [];
  hardware.start.mockImplementation(async (stream) => {
    listened.push(stream);
    return { level: () => 0, stop() {} };
  });
  try {
    hardware.open.mockResolvedValueOnce(first.stream);
    await startRecording(workspaceId, noteId, "en");
    if (when === "resuming") {
      pauseRecording();
      say({ t: "closed", code: 1000 });
      await until(() => phase() === "paused");
      hardware.open.mockResolvedValueOnce(second.stream);
    }
    const connecting = Promise.withResolvers<VoiceStartResult>();
    let starts = 0;
    startVoice = () =>
      ++starts === 1 ? connecting.promise : { ...ready, id: `voice-${starts + 1}` };
    const resuming = when === "resuming" ? resumeRecording() : undefined;
    if (!resuming) say({ t: "closed", code: 1006 });
    await until(() => starts === 1);
    hardware.open.mockResolvedValue(third.stream);
    (resuming ? second : first).track.onended?.();
    connecting.resolve({ ...ready, id: "voice-2" });
    await resuming;
    if (resuming) {
      expect(phase()).toBe("paused");
      await resumeRecording();
    }
    await until(() => live.active?.sessionId === "voice-3");
    expect(live.active?.stream).toBe(third.stream);
    expect(listened.at(-1)).toBe(third.stream);
  } finally {
    timers.restore();
  }
});

test("removing a workspace ends its recording first", async () => {
  await startRecording(workspaceId, noteId, "en");
  const ending = finishRecordingIn(workspaceId);
  expect(phase()).toBe("stopping");
  say({ t: "final", text: "last words", speaker: "1", startMs: 0, endMs: 900 });
  say({ t: "closed", code: 1000 });
  await ending;
  expect(linesOf()).toEqual(["last words"]);
  await startRecording(workspaceId, noteId, "en");
  await finishRecordingIn(crypto.randomUUID());
  expect(phase()).toBe("recording");
});

test("lines heard while an older recording is removed stay", async () => {
  const old = {
    id: "raaaaaaaa0000",
    startedAt: 1,
    language: "en",
    takes: [],
    speakers: {},
    lines: [],
  };
  let disk: TranscriptFile = { version: 1, recordings: [old] };
  notesApi.readTranscript = async () => disk;
  notesApi.saveTranscript = async (_workspace, _note, edits) => {
    const byId = new Map(disk.recordings.map((r) => [r.id, r]));
    for (const edit of edits) {
      if (edit.after) byId.set(edit.id, edit.after);
      else byId.delete(edit.id);
    }
    disk = { ...disk, recordings: [...byId.values()] };
  };
  const answered = Promise.withResolvers<void>();
  let asked = false;
  notesApi.removeRecording = async (_workspace, _note, id) => {
    const next = { ...disk, recordings: disk.recordings.filter((r) => r.id !== id) };
    disk = next;
    asked = true;
    await answered.promise;
    return next;
  };
  await startRecording(workspaceId, noteId, "en");
  say({ t: "final", text: "first", speaker: "1", startMs: 0, endMs: 900 });
  const removing = removeStoredRecording(workspaceId, noteId, old.id, true);
  await until(() => asked);
  say({ t: "final", text: "said meanwhile", speaker: "1", startMs: 1000, endMs: 1900 });
  const flushed = flushPendingTranscripts();
  answered.resolve();
  await removing;
  await flushed;
  expect(linesOf()).toEqual(["first", "said meanwhile"]);
  expect(disk.recordings.map((r) => r.lines.map((l) => l.text))).toEqual([
    ["first", "said meanwhile"],
  ]);
});

test("going to sleep pauses the recording at that moment", async () => {
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  const stop = watchRecordingInterruptions();
  try {
    await startRecording(workspaceId, noteId, "en");
    clock.mockReturnValue(10_000 + 8 * 3_600_000);
    sleeping?.({ at: 70_000 });
    say({ t: "closed", code: 1006 });
    await until(() => phase() === "paused");
    expect(takesOf().map((take) => take.seconds)).toEqual([60]);
    expect(useRecorderStore.getState().baseMs).toBe(60_000);
    expect(alerts()).toBe(1);
  } finally {
    stop();
    clock.mockRestore();
  }
});

test("a start the app refuses says so", async () => {
  startVoice = () => ({ status: "failed", reason: "in-use", message: "already on" });
  await startRecording(workspaceId, noteId, "en");
  expect(told.map((toast) => toast.kind)).toEqual(["error"]);
});

test("stopping while the recording starts ends it once it has", async () => {
  const connecting = Promise.withResolvers<VoiceStartResult>();
  let starts = 0;
  startVoice = () => {
    starts++;
    return connecting.promise;
  };
  const starting = startRecording(workspaceId, noteId, "en");
  await until(() => starts === 1);
  expect(recordingInProgress()).toBeUndefined();
  stopRecording();
  connecting.resolve(ready);
  await starting;
  expect(phase()).toBe("stopping");
});

test("a piece of audio that could not be written is written again, in order", async () => {
  const written: string[] = [];
  let failing = true;
  notesApi.appendAudio = async (_workspace, _note, _file, audio) => {
    if (failing) throw new Error("EBUSY");
    written.push(new TextDecoder().decode(audio));
  };
  await startRecording(workspaceId, noteId, "en");
  const media = FakeMediaRecorder.made[0];
  media?.ondataavailable?.({ data: new Blob(["head"]) });
  await live.active?.writes;
  expect(useRecorderStore.getState().audioStatus).toBe("failed");
  failing = false;
  media?.ondataavailable?.({ data: new Blob(["one"]) });
  await live.active?.writes;
  expect(written).toEqual(["head", "one"]);
  expect(useRecorderStore.getState().audioStatus).toBe("saved");
  expect(told).toHaveLength(1);
});

test("running out of the month's time is told outside the app too", async () => {
  await startRecording(workspaceId, noteId, "en");
  say({ t: "limit", reason: "quota" });
  say({ t: "closed", code: 1000 });
  await until(() => phase() === "idle");
  expect(alerts()).toBe(1);
});

test("a file recorder that fails starts again once, then says so", async () => {
  let starts = 1;
  startVoice = () => ({ ...ready, id: `voice-${starts++}` });
  await startRecording(workspaceId, noteId, "en");
  const fail = () => {
    const media = FakeMediaRecorder.made.at(-1);
    if (media) media.state = "inactive";
    media?.onerror?.();
  };
  fail();
  expect(calls).toContain("voiceCancel");
  say({ t: "closed", code: 1000 });
  await until(() => live.active?.sessionId === "voice-2");
  expect(FakeMediaRecorder.made.at(-1)?.state).toBe("recording");
  fail();
  expect(phase()).toBe("recording");
  expect(told.at(-1)?.kind).toBe("error");
});

test.each([
  "an outage",
  "a hand-over",
] as const)("speech held during %s is still sent when the recording is paused", async (during) => {
  const timers = quickTimers("never");
  let starts = 0;
  startVoice = () =>
    ++starts === 1
      ? ready
      : during === "an outage" && starts === 2
        ? offline
        : { ...ready, id: "voice-2" };
  try {
    await startRecording(workspaceId, noteId, "en");
    const hear = hardware.start.mock.calls[0]?.[2];
    if (during === "an outage") {
      say({ t: "closed", code: 1006 });
      await until(() => starts === 2 && live.active?.reconnect?.attempting === false);
    } else say({ t: "limit", reason: "session" });
    for (let i = 0; i < 10; i++) hear?.(frame());
    pauseRecording();
    expect(live.active?.stream ?? null).toBeNull();
    if (during === "a hand-over") say({ t: "closed", code: 1000 });
    await until(() => live.active?.sessionId === "voice-2");
    expect(calls.filter((call) => call === "voiceAudio")).toHaveLength(10);
    say({ t: "final", text: "held words", speaker: "1", startMs: 0, endMs: 900 }, "voice-2");
    say({ t: "closed", code: 1000 }, "voice-2");
    await until(() => phase() === "paused");
    expect(linesOf()).toEqual(["held words"]);
    expect(FakeMediaRecorder.made.every((media) => media.state === "inactive")).toBe(true);
  } finally {
    timers.restore();
  }
});

test("speech lost in a dead connection is sent again, from after the last words heard", async () => {
  const clock = spyOn(Date, "now").mockReturnValue(100_000);
  try {
    await startRecording(workspaceId, noteId, "en");
    const hear = hardware.start.mock.calls[0]?.[2];
    for (let i = 0; i < 100; i++) {
      clock.mockReturnValue(100_000 + i * 100);
      hear?.(frame());
      if (i === 40) say({ t: "final", text: "heard", speaker: "1", startMs: 0, endMs: 900 });
    }
    calls.length = 0;
    clock.mockReturnValue(110_000);
    startVoice = () => ({ ...ready, id: "voice-2" });
    say({ t: "closed", code: 1006, lostMs: 9000 });
    await until(() => live.active?.sessionId === "voice-2");
    expect(calls.filter((call) => call === "voiceAudio")).toHaveLength(64);
    expect(live.active?.replayMs).toBe(6400);
  } finally {
    clock.mockRestore();
  }
});

test("a microphone that gives no sound is told once", async () => {
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  try {
    await startRecording(workspaceId, noteId, "en");
    clock.mockReturnValue(10_000 + SILENT_AFTER_MS);
    await until(() => alerts() > 0);
    await Bun.sleep(250);
    expect(alerts()).toBe(1);
    expect(told.map((toast) => toast.kind)).toEqual(["warning"]);
  } finally {
    clock.mockRestore();
  }
});

test("a task's recording is the parent's note too", () => {
  const parent = crypto.randomUUID();
  const before = useWorkspacesStore.getState().workspaces;
  const meta = (id: string, task?: object) => ({ id, name: id, tabs: [], ...(task && { task }) });
  useWorkspacesStore.setState({
    workspaces: [meta(parent), meta(workspaceId, { parentId: parent })] as never,
  });
  try {
    const state = { phase: "recording" as const, workspaceId, noteId };
    expect(recordsNote(state, parent, noteId)).toBe(true);
    expect(recordsNote(state, crypto.randomUUID(), noteId)).toBe(false);
    expect(recordsNote({ ...state, phase: "idle" }, parent, noteId)).toBe(false);
  } finally {
    useWorkspacesStore.setState({ workspaces: before });
  }
});

test("going on with a recording takes away the notice that it paused", async () => {
  const dismiss = spyOn(toasts, "dismissToast");
  try {
    await startRecording(workspaceId, noteId, "en");
    sleeping?.({ at: Date.now() });
    say({ t: "closed", code: 1000 });
    await until(() => phase() === "paused");
    expect(dismiss).not.toHaveBeenCalled();
    startVoice = () => ({ ...ready, id: "voice-2" });
    await resumeRecording();
    expect(phase()).toBe("recording");
    expect(dismiss).toHaveBeenCalledTimes(1);
  } finally {
    dismiss.mockRestore();
  }
});
