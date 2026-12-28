import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { type ToastInput, watchToasts } from "../../../../../src/renderer/components/ui/toast";
import { notesApi } from "../../../../../src/renderer/services/notes/api";
import {
  dropRecording,
  finishOpenRecording,
  markRecording,
  pauseRecording,
  reconnectDelayMs,
  resumeRecording,
  startRecording,
  stopRecording,
  useRecorderStore,
} from "../../../../../src/renderer/services/notes/recorder";
import { watchInterruptedRecording } from "../../../../../src/renderer/services/notes/recorder-interrupted";
import { live } from "../../../../../src/renderer/services/notes/recorder-state";
import { summarizeOwed } from "../../../../../src/renderer/services/notes/summary-owed";
import {
  flushPendingTranscripts,
  useTranscriptsStore,
} from "../../../../../src/renderer/services/notes/transcripts";
import { voiceAvailabilityNow } from "../../../../../src/renderer/services/voice/availability";
import * as capture from "../../../../../src/renderer/services/voice/capture";
import { startNoteRemovalListener } from "../../../../../src/renderer/state/note-removal";
import { openOrRevealNoteTab } from "../../../../../src/renderer/state/operations/tabs";
import { useNoteSummarySettings } from "../../../../../src/renderer/state/stores/note-summary";
import { useTabsStore } from "../../../../../src/renderer/state/stores/tabs";
import type { TranscriptFile } from "../../../../../src/shared/notes/transcript";
import {
  VOICE_CLOSE_SIGNED_OUT,
  type VoiceEvent,
  type VoiceStartResult,
} from "../../../../../src/shared/remote/voice";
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
let noteChanged: ((payload: NoteChanged) => void) | undefined;
const ready: VoiceStartResult = {
  status: "ready",
  id: "voice-1",
  sampleRate: 24000,
  maxSeconds: 60,
};

let kept = new Map<string, string>();
let restoreStorage = () => {};

beforeEach(async () => {
  ({ kept, restore: restoreStorage } = useMemoryLocalStorage());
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

test("removing a notes location closes its tab and stops its active recorder", async () => {
  const hardware = mockHardware();
  const { tabId } = openOrRevealNoteTab(workspaceId, noteId);
  const unlisten = startNoteRemovalListener();
  try {
    await startRecording(workspaceId, noteId, "en");
    expect(useRecorderStore.getState().phase).toBe("recording");
    noteChanged?.({ change: "removed", locationKey: "local:/notes", workspaceIds: [workspaceId] });
    expect(useTabsStore.getState().byWorkspace[workspaceId]?.[tabId]).toBeUndefined();
    expect(useRecorderStore.getState().phase).toBe("idle");
    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    expect(hardware.stopCapture).toHaveBeenCalledTimes(1);
    expect(calls).toContain("voiceCancel");
    expect(useTranscriptsStore.getState().byNote[key]).toBeUndefined();
  } finally {
    unlisten();
    hardware.restore();
  }
});

test("stops a microphone acquired after its recording was dropped", async () => {
  const hardware = mockHardware();
  const entered = Promise.withResolvers<void>();
  const opening = Promise.withResolvers<MediaStream>();
  hardware.open.mockImplementationOnce(() => {
    entered.resolve();
    return opening.promise;
  });
  try {
    const starting = startRecording(workspaceId, noteId, "en");
    await entered.promise;
    dropRecording(workspaceId, noteId);
    opening.resolve(hardware.stream);
    await starting;

    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    expect(calls).not.toContain("voiceStart");
    expect(useRecorderStore.getState().phase).toBe("idle");
  } finally {
    hardware.restore();
  }
});

test("drops capture and its session when audio setup completes after deletion", async () => {
  const hardware = mockHardware();
  const entered = Promise.withResolvers<void>();
  const captureReady = Promise.withResolvers<capture.Capture>();
  hardware.start.mockImplementationOnce(() => {
    entered.resolve();
    return captureReady.promise;
  });
  try {
    const starting = startRecording(workspaceId, noteId, "en");
    await entered.promise;
    dropRecording(workspaceId, noteId);
    captureReady.resolve(hardware.running);
    await starting;

    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    expect(hardware.stopCapture).toHaveBeenCalledTimes(1);
    expect(calls).toContain("voiceCancel");
    expect(useRecorderStore.getState().phase).toBe("idle");
  } finally {
    hardware.restore();
  }
});

test.each([
  "reply",
  "capture",
] as const)("does not start a recording when the voice socket closes before %s", async (before) => {
  const hardware = mockHardware();
  const close = () => {
    if (!voiceEvent) throw new Error("missing voice listener");
    voiceEvent({ id: ready.id, event: { t: "closed", code: 1006 } });
  };
  if (before === "reply")
    startVoice = () => {
      close();
      return ready;
    };
  else
    hardware.start.mockImplementationOnce(async () => {
      close();
      return hardware.running;
    });
  try {
    await startRecording(workspaceId, noteId, "en");
    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    expect(hardware.start).toHaveBeenCalledTimes(before === "capture" ? 1 : 0);
    expect(hardware.stopCapture).toHaveBeenCalledTimes(before === "capture" ? 1 : 0);
    expect(useRecorderStore.getState().phase).toBe("idle");
  } finally {
    hardware.restore();
  }
});

test("pause releases the microphone and excludes waiting for the server from the next take", async () => {
  const hardware = mockHardware();
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  const paused = Promise.withResolvers<void>();
  const unsubscribe = useRecorderStore.subscribe((state) => {
    if (state.phase === "paused") paused.resolve();
  });
  try {
    await startRecording(workspaceId, noteId, "en");
    clock.mockReturnValue(15_000);
    pauseRecording();

    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    expect(useRecorderStore.getState()).toMatchObject({
      phase: "pausing",
      baseMs: 5000,
      takeSince: null,
    });
    if (!voiceEvent) throw new Error("missing voice listener");
    clock.mockReturnValue(18_000);
    voiceEvent({ id: ready.id, event: { t: "done", seconds: 5 } });
    voiceEvent({ id: ready.id, event: { t: "closed", code: 1000 } });
    await paused.promise;
    await resumeRecording();

    expect(useTranscriptsStore.getState().byNote[key]?.recordings[0]?.takes).toMatchObject([
      { seconds: 5, offsetMs: 0 },
      { offsetMs: 5000 },
    ]);
  } finally {
    unsubscribe();
    clock.mockRestore();
    hardware.restore();
  }
});

test.each([
  false,
  true,
])("4001 finalizes the recording with next take queued=%p", async (chaining) => {
  const hardware = mockHardware();
  const idle = Promise.withResolvers<void>();
  const unsubscribe = useRecorderStore.subscribe((state) => {
    if (state.phase === "idle") idle.resolve();
  });
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    voiceEvent({ id: ready.id, event: { t: "final", text: "one", speaker: "1" } });
    voiceEvent({ id: ready.id, event: { t: "final", text: "two", speaker: "2" } });
    if (chaining) {
      voiceEvent({ id: ready.id, event: { t: "limit", reason: "session" } });
      expect(useRecorderStore.getState().phase).toBe("recording");
    }
    voiceEvent({ id: ready.id, event: { t: "closed", code: VOICE_CLOSE_SIGNED_OUT } });
    await idle.promise;
    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    expect(hardware.stopCapture).toHaveBeenCalledTimes(1);
    expect(calls.filter((call) => call === "voiceStart")).toHaveLength(1);
    expect(calls).not.toContain("voiceTranscribe");
    const recording = useTranscriptsStore.getState().byNote[key]?.recordings[0];
    expect(recording?.takes).toHaveLength(1);
    expect(recording?.takes[0]?.token).toBeUndefined();
    expect(recording?.lines.map((line) => line.text)).toEqual(["one", "two"]);
  } finally {
    unsubscribe();
    hardware.restore();
  }
});

test("a live line stays undecided until its voice print settles the speaker", async () => {
  const hardware = mockHardware();
  let onSamples: ((samples: Float32Array) => void) | undefined;
  hardware.start.mockImplementation(async (_stream, _rate, _send, options) => {
    onSamples = options?.onSamples;
    return hardware.running;
  });
  const printed = Promise.withResolvers<number[] | null>();
  let asked = 0;
  notesApi.voicePrint = async (audio) => {
    if (audio.length === 8000) return [1, 0];
    asked++;
    return printed.promise;
  };
  startVoice = () => ({ ...ready, sampleRate: 16_000 });
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent || !onSamples) throw new Error("missing voice listener");
    onSamples(new Float32Array(16_000 * 3));
    voiceEvent({
      id: ready.id,
      event: { t: "final", text: "one", speaker: "1", startMs: 0, endMs: 2000 },
    });
    expect(useRecorderStore.getState().undecided).toEqual([0]);
    while (!asked) await Bun.sleep(1);
    expect(useRecorderStore.getState().undecided).toEqual([0]);
    printed.resolve([1, 0]);
    while (useRecorderStore.getState().undecided.length) await Bun.sleep(1);
    expect(useTranscriptsStore.getState().byNote[key]?.recordings[0]?.lines[0]?.speaker).toBe("1");
  } finally {
    hardware.restore();
  }
});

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

const takesOf = () => useTranscriptsStore.getState().byNote[key]?.recordings[0]?.takes ?? [];

test.each([
  [0, 0],
  [1, 1000],
  [2, 2000],
  [3, 5000],
  [4, 10_000],
  [9, 10_000],
])("after %d failed reconnects the next try waits %d ms", (failures, ms) => {
  expect(reconnectDelayMs(failures)).toBe(ms);
});

test.each([
  1006, 1000,
])("a socket closed with %d mid-recording keeps the microphone and file going into a new take", async (code) => {
  const hardware = mockHardware();
  const restoreMedia = withMediaRecorder();
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  const second = Promise.withResolvers<VoiceStartResult>();
  let starts = 0;
  startVoice = () => (++starts === 1 ? ready : second.promise);
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    clock.mockReturnValue(70_000);
    voiceEvent({ id: ready.id, event: { t: "closed", code } });
    await until(() => starts === 2);

    expect(useRecorderStore.getState()).toMatchObject({
      phase: "recording",
      reconnecting: true,
      takeSince: 10_000,
    });
    expect(FakeMediaRecorder.made.map((m) => m.state)).toEqual(["recording"]);
    expect(hardware.stopTrack).not.toHaveBeenCalled();
    expect(hardware.stopCapture).not.toHaveBeenCalled();
    const send = hardware.start.mock.calls[0]![2];
    for (let j = 0; j < 50; j++) send(new Uint8Array(4800));
    expect(calls.filter((c) => c === "voiceAudio")).toHaveLength(0);
    clock.mockReturnValue(75_000);
    second.resolve({ ...ready, id: "voice-2" });
    await until(() => takesOf().length === 2);

    expect(useRecorderStore.getState()).toMatchObject({
      phase: "recording",
      reconnecting: false,
      baseMs: 65_000,
      takeSince: 75_000,
    });
    expect(FakeMediaRecorder.made.map((m) => m.state)).toEqual(["inactive", "recording"]);
    expect(FakeMediaRecorder.made[1]?.stream).toBe(hardware.stream);
    expect(calls.filter((c) => c === "voiceAudio")).toHaveLength(50);
    voiceEvent({
      id: "voice-2",
      event: { t: "final", text: "recovered", startMs: 500, endMs: 1500 },
    });
    expect(useTranscriptsStore.getState().byNote[key]?.recordings[0]?.lines[0]).toMatchObject({
      startMs: 60500,
      endMs: 61500,
      text: "recovered",
    });
    send(new Uint8Array(4800));
    expect(calls.filter((c) => c === "voiceAudio")).toHaveLength(51);
    expect(takesOf()).toMatchObject([
      { offsetMs: 0, seconds: 65 },
      { offsetMs: 65_000, seconds: 0 },
    ]);
    expect(hardware.stopTrack).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    restoreMedia();
    hardware.restore();
  }
});

test.each([
  [["network"], [1000]],
  [
    ["network", "busy", "failed"],
    [1000, 2000, 5000],
  ],
  [
    ["rate-limited", "unavailable", "network", "in-use", "network"],
    [1000, 2000, 5000, 10_000, 10_000],
  ],
] as const)("retries a dropped take after %p with backoff %p while still recording", async (failures, delays) => {
  const hardware = mockHardware();
  const restoreMedia = withMediaRecorder();
  const timers = quickTimers();
  const results: VoiceStartResult[] = [
    ready,
    ...failures.map((reason) => ({ status: "failed" as const, reason, message: reason })),
    { ...ready, id: "voice-2" },
  ];
  startVoice = () => {
    const next = results.shift();
    if (!next) throw new Error("too many starts");
    return next;
  };
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    voiceEvent({ id: ready.id, event: { t: "closed", code: 1006 } });
    await until(() => takesOf().length === 2);

    expect(timers.delays).toEqual([...delays]);
    expect(useRecorderStore.getState()).toMatchObject({ phase: "recording", reconnecting: false });
    expect(hardware.stopTrack).not.toHaveBeenCalled();
    expect(FakeMediaRecorder.made.map((m) => m.state)).toEqual(["inactive", "recording"]);
  } finally {
    timers.restore();
    restoreMedia();
    hardware.restore();
  }
});

test.each([
  "signed-out",
  "quota",
  "outdated",
] as const)("a reconnect refused as %s ends the recording", async (reason) => {
  const hardware = mockHardware();
  const restoreMedia = withMediaRecorder();
  let starts = 0;
  startVoice = () => (++starts === 1 ? ready : { status: "failed", reason, message: reason });
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    voiceEvent({ id: ready.id, event: { t: "closed", code: 1006 } });
    await until(() => useRecorderStore.getState().phase === "idle");

    expect(starts).toBe(2);
    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    expect(FakeMediaRecorder.made.map((m) => m.state)).toEqual(["inactive"]);
    expect(takesOf()).toHaveLength(1);
  } finally {
    restoreMedia();
    hardware.restore();
  }
});

test.each([
  ["pause", "paused"],
  ["stop", "idle"],
] as const)("%s while reconnecting stops retrying and the file", async (action, phase) => {
  const hardware = mockHardware();
  const restoreMedia = withMediaRecorder();
  let starts = 0;
  startVoice = () =>
    ++starts === 1 ? ready : { status: "failed", reason: "network", message: "offline" };
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    voiceEvent({ id: ready.id, event: { t: "closed", code: 1006 } });
    await until(() => starts === 2);
    await Bun.sleep(5);
    if (action === "pause") pauseRecording();
    else stopRecording();
    await until(() => useRecorderStore.getState().phase === phase);
    await Bun.sleep(1100);

    expect(starts).toBe(2);
    expect(useRecorderStore.getState().reconnecting).toBe(false);
    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    expect(FakeMediaRecorder.made.map((m) => m.state)).toEqual(["inactive"]);
  } finally {
    restoreMedia();
    hardware.restore();
  }
});

test("a new take never stores a legacy upload token", async () => {
  const hardware = mockHardware();
  startVoice = () => ({ ...ready, transcribeToken: "token-1" });
  try {
    await startRecording(workspaceId, noteId, "en");
    expect(takesOf()[0]?.token).toBeUndefined();
  } finally {
    hardware.restore();
  }
});

const linesOf = () =>
  useTranscriptsStore.getState().byNote[key]?.recordings[0]?.lines.map((line) => line.text);

test("a long disconnect preserves the local recording across takes", async () => {
  const hardware = mockHardware();
  const restoreMedia = withMediaRecorder();
  const timers = quickTimers("splitDroppedTake(");
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  const second = Promise.withResolvers<VoiceStartResult>();
  let starts = 0;
  startVoice = () => (++starts === 1 ? { ...ready, transcribeToken: "token-1" } : second.promise);
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    clock.mockReturnValue(70_000);
    voiceEvent({ id: ready.id, event: { t: "closed", code: 1006 } });
    const send = hardware.start.mock.calls[0]![2];
    for (let i = 0; i < 250; i++) send(new Uint8Array(4800));
    clock.mockReturnValue(180_000);
    await until(() => takesOf().length === 2);

    expect(timers.delays).toEqual([110_000]);
    expect(takesOf()).toMatchObject([
      { offsetMs: 0, seconds: 170 },
      { offsetMs: 170_000, seconds: 0 },
    ]);
    expect(takesOf()[1]?.token).toBeUndefined();
    expect(FakeMediaRecorder.made.map((m) => m.state)).toEqual(["inactive", "recording"]);
    expect(useRecorderStore.getState()).toMatchObject({ phase: "recording", reconnecting: true });

    clock.mockReturnValue(200_000);
    second.resolve({ ...ready, id: "voice-2", transcribeToken: "token-2" });
    await until(() => takesOf().length === 3);
    expect(calls.filter((c) => c === "voiceAudio")).toHaveLength(200);

    expect(takesOf()).toMatchObject([
      { offsetMs: 0, seconds: 170 },
      { offsetMs: 170_000, seconds: 20 },
      { offsetMs: 190_000 },
    ]);
    expect(FakeMediaRecorder.made.map((m) => m.state)).toEqual([
      "inactive",
      "inactive",
      "recording",
    ]);
    expect(hardware.stopTrack).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    timers.restore();
    restoreMedia();
    hardware.restore();
  }
});

test("a session at its time limit hands over without stopping the microphone or the file", async () => {
  const hardware = mockHardware();
  const restoreMedia = withMediaRecorder();
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  let starts = 0;
  startVoice = () => ({ ...ready, id: `voice-${++starts}` });
  const sent = () => calls.filter((call) => call === "voiceAudio").length;
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    const send = hardware.start.mock.calls[0]![2];
    send(new Uint8Array(4800));
    expect(sent()).toBe(1);
    clock.mockReturnValue(20_000);
    voiceEvent({ id: "voice-1", event: { t: "limit", reason: "session" } });
    send(new Uint8Array(4800));
    send(new Uint8Array(4800));
    expect(sent()).toBe(1);
    expect(hardware.stopTrack).not.toHaveBeenCalled();
    expect(FakeMediaRecorder.made.map((m) => m.state)).toEqual(["recording"]);

    clock.mockReturnValue(23_000);
    voiceEvent({
      id: "voice-1",
      event: { t: "final", text: "before", speaker: "1", startMs: 8000, endMs: 10_000 },
    });
    voiceEvent({ id: "voice-1", event: { t: "closed", code: 1000 } });
    await until(() => takesOf().length === 2);

    expect(sent()).toBe(3);
    expect(hardware.start).toHaveBeenCalledTimes(1);
    expect(hardware.stopTrack).not.toHaveBeenCalled();
    expect(takesOf()).toMatchObject([{ offsetMs: 0, seconds: 13 }, { offsetMs: 13_000 }]);
    expect(linesOf()).toEqual(["before"]);
    expect(useRecorderStore.getState()).toMatchObject({ phase: "recording", reconnecting: false });
  } finally {
    clock.mockRestore();
    restoreMedia();
    hardware.restore();
  }
});

test("pausing while a session hands over keeps its last words", async () => {
  const hardware = mockHardware();
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    voiceEvent({ id: ready.id, event: { t: "limit", reason: "session" } });
    pauseRecording();
    expect(useRecorderStore.getState().phase).toBe("pausing");
    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    voiceEvent({ id: ready.id, event: { t: "final", text: "last words", speaker: "1" } });
    voiceEvent({ id: ready.id, event: { t: "closed", code: 1000 } });
    await until(() => useRecorderStore.getState().phase === "paused");
    expect(linesOf()).toEqual(["last words"]);
    expect(calls.filter((call) => call === "voiceStart")).toHaveLength(1);
  } finally {
    hardware.restore();
  }
});

test("words not yet final stay as a line when the connection drops", async () => {
  const hardware = mockHardware();
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    clock.mockReturnValue(15_000);
    voiceEvent({ id: ready.id, event: { t: "partial", text: "half", speaker: "1" } });
    clock.mockReturnValue(19_000);
    voiceEvent({ id: ready.id, event: { t: "partial", text: "half a sentence", speaker: "1" } });
    voiceEvent({ id: ready.id, event: { t: "closed", code: 1006 } });
    expect(useTranscriptsStore.getState().byNote[key]?.recordings[0]?.lines).toMatchObject([
      { text: "half a sentence", startMs: 3000, endMs: 9000 },
    ]);
    expect(useRecorderStore.getState().spoken).toEqual([]);
  } finally {
    clock.mockRestore();
    hardware.restore();
  }
});

test("a line being checked stays while the next person speaks, and when the connection drops", async () => {
  const hardware = mockHardware();
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  try {
    await startRecording(workspaceId, noteId, "en");
    const hearIt = (at: number, t: "partial" | "final", text: string, speaker: string) => {
      clock.mockReturnValue(at);
      voiceEvent?.({ id: ready.id, event: { t, text, speaker } });
    };
    const spoken = () => useRecorderStore.getState().spoken.map((part) => part.text);
    hearIt(15_000, "partial", "First of all.", "1");
    hearIt(17_000, "partial", "Yes I agree.", "2");
    hearIt(18_000, "partial", "Something else", "1");
    expect(spoken()).toEqual(["First of all.", "Yes I agree.", "Something else"]);
    hearIt(18_500, "final", "First off, all.", "1");
    expect(spoken()).toEqual(["Yes I agree.", "Something else"]);
    voiceEvent?.({ id: ready.id, event: { t: "closed", code: 1006 } });
    expect(spoken()).toEqual([]);
    expect(linesOf()).toEqual(["First off, all.", "Yes I agree.", "Something else"]);
  } finally {
    clock.mockRestore();
    hardware.restore();
  }
});

test("a line kept when the connection drops begins after the last final one", async () => {
  const hardware = mockHardware();
  const clock = spyOn(Date, "now").mockReturnValue(10_000);
  try {
    await startRecording(workspaceId, noteId, "en");
    clock.mockReturnValue(18_200);
    voiceEvent?.({
      id: ready.id,
      event: { t: "final", text: "All settled.", speaker: "1", startMs: 6000, endMs: 8000 },
    });
    voiceEvent?.({ id: ready.id, event: { t: "partial", text: "And then", speaker: "1" } });
    clock.mockReturnValue(19_000);
    voiceEvent?.({ id: ready.id, event: { t: "closed", code: 1006 } });
    expect(useTranscriptsStore.getState().byNote[key]?.recordings[0]?.lines).toMatchObject([
      { text: "All settled.", startMs: 6000, endMs: 8000 },
      { text: "And then", startMs: 8000, endMs: 9000 },
    ]);
  } finally {
    clock.mockRestore();
    hardware.restore();
  }
});

test("nothing still being checked is kept once the server has settled every line", async () => {
  const hardware = mockHardware();
  try {
    await startRecording(workspaceId, noteId, "en");
    const send = (t: "partial" | "final", text: string) =>
      voiceEvent?.({ id: ready.id, event: { t, text, speaker: "1" } });
    send("partial", "Um, well");
    send("partial", "Ship it on Tuesday.");
    send("partial", "Then rest.");
    pauseRecording();
    send("final", "Ship it on Tuesday.");
    voiceEvent?.({ id: ready.id, event: { t: "done", seconds: 5 } });
    voiceEvent?.({ id: ready.id, event: { t: "closed", code: 1000 } });
    await until(() => useRecorderStore.getState().phase === "paused");
    expect(linesOf()).toEqual(["Ship it on Tuesday."]);
  } finally {
    hardware.restore();
  }
});

test.each([
  ["goes on with another microphone", true, "recording"],
  ["pauses when no microphone is left", false, "paused"],
] as const)("a recording whose microphone is unplugged %s", async (_name, another, phase) => {
  const hardware = mockHardware();
  try {
    await startRecording(workspaceId, noteId, "en", "auto", { deviceId: "usb" });
    const asked: (string | undefined)[] = [];
    const next = { getTracks: () => [{ stop() {} }] } as unknown as MediaStream;
    hardware.open.mockImplementation(async (deviceId) => {
      asked.push(deviceId);
      if (deviceId || !another) throw new capture.CaptureError("no-microphone", "gone");
      return next;
    });
    voiceEvent?.({ id: ready.id, event: { t: "partial", text: "Last words", speaker: "1" } });
    hardware.track.onended?.();
    expect(calls).toContain("voiceCancel");
    startVoice = () => ({ ...ready, id: "voice-2" });
    voiceEvent?.({ id: ready.id, event: { t: "closed", code: 1000 } });
    await until(
      () =>
        useRecorderStore.getState().phase === phase && !useRecorderStore.getState().reconnecting,
    );
    expect(asked).toEqual(["usb", undefined]);
    expect(linesOf()).toEqual(["Last words"]);
    expect(live.active?.stream ?? null).toBe(another ? next : null);
  } finally {
    hardware.restore();
  }
});

test("asks the app to alert once when reconnecting fails for 30 seconds", async () => {
  const hardware = mockHardware();
  const restoreMedia = withMediaRecorder();
  const timers = quickTimers();
  let now = 10_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  let starts = 0;
  startVoice = () => {
    starts += 1;
    if (starts === 1) return ready;
    if (starts === 5) return { ...ready, id: "voice-2" };
    now += 12_000;
    return { status: "failed", reason: "network", message: "offline" };
  };
  try {
    await startRecording(workspaceId, noteId, "en");
    if (!voiceEvent) throw new Error("missing voice listener");
    voiceEvent({ id: ready.id, event: { t: "closed", code: 1006 } });
    await until(() => takesOf().length === 2);

    expect(calls.filter((call) => call === "recordingAlert")).toHaveLength(1);
  } finally {
    clock.mockRestore();
    timers.restore();
    restoreMedia();
    hardware.restore();
  }
});

test("a voice start the app could not deliver ends the recording instead of leaving it starting", async () => {
  const hardware = mockHardware();
  startVoice = () => Promise.reject(new Error("channel closed"));
  try {
    await startRecording(workspaceId, noteId, "en");
    expect(useRecorderStore.getState().phase).toBe("idle");
    expect(hardware.stopTrack).toHaveBeenCalledTimes(1);
    expect(useTranscriptsStore.getState().byNote[key]?.recordings ?? []).toEqual([]);
  } finally {
    hardware.restore();
  }
});

test("important times are relative to the recording and meeting preferences are local", async () => {
  const hardware = mockHardware();
  const clock = spyOn(Date, "now").mockReturnValue(10000);
  try {
    await startRecording(workspaceId, noteId, "ko", "auto", {
      deviceId: "mic-2",
      memo: true,
      summarize: false,
    });
    expect(hardware.open).toHaveBeenCalledWith("mic-2");
    clock.mockReturnValue(13500);
    markRecording();
    expect(useTranscriptsStore.getState().byNote[key]?.recordings[0]).toMatchObject({
      highlights: [3500],
      includeMemo: true,
      skipSummary: true,
    });
  } finally {
    clock.mockRestore();
    hardware.restore();
  }
});

function holdTimers(heldMs: number) {
  const original = globalThis.setTimeout;
  const held: (() => void)[] = [];
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    ms?: number,
  ) => {
    if (ms !== heldMs) return original(run, ms);
    held.push(run);
    return 0;
  }) as typeof setTimeout);
  return {
    held,
    async release() {
      spy.mockRestore();
      for (const run of held) run();
      await new Promise((resolve) => original(resolve, 0));
    },
  };
}

test.each([
  "recording",
  "paused",
  "pausing",
] as const)("closing ends a recording that is %s and saves it", async (phase) => {
  const hardware = mockHardware();
  const restoreMedia = withMediaRecorder();
  const closed = holdTimers(10_000);
  const saved: unknown[] = [];
  notesApi.saveTranscript = async (_workspace, _note, edits) => {
    saved.push(...edits);
  };
  try {
    await startRecording(workspaceId, noteId, "en");
    if (phase !== "recording") pauseRecording();
    if (phase === "paused") {
      voiceEvent?.({ id: ready.id, event: { t: "closed", code: 1000 } });
      await until(() => useRecorderStore.getState().phase === "paused");
    }
    const finished = finishOpenRecording();
    if (phase !== "paused") voiceEvent?.({ id: ready.id, event: { t: "closed", code: 1000 } });
    await finished;
    await flushPendingTranscripts();
    expect(useRecorderStore.getState().phase).toBe("idle");
    expect(saved.length).toBeGreaterThan(0);

    const summarize = spyOn(notesApi, "summarize").mockResolvedValue(null);
    const recordingId = useTranscriptsStore.getState().byNote[key]?.recordings.at(-1)?.id;
    expect(recordingId).toBeDefined();
    useNoteSummarySettings.setState({ enabled: true });
    await summarizeOwed();
    expect(summarize.mock.calls).toEqual([[workspaceId, noteId, recordingId, "auto"]] as never);
    await summarizeOwed();
    expect(summarize).toHaveBeenCalledTimes(1);
    summarize.mockRestore();
    expect(closed.held).toHaveLength(2);
  } finally {
    await closed.release();
    restoreMedia();
    hardware.restore();
  }
});

test("a recording cut off by a crash is told about once, when the app is back", () => {
  const told: ToastInput[] = [];
  const unwatch = watchToasts((toast) => told.push(toast));
  try {
    const stop = watchInterruptedRecording();
    useRecorderStore.setState({ phase: "recording", workspaceId, noteId });
    stop();
    useRecorderStore.setState({ phase: "idle", workspaceId: null, noteId: null });
    expect(told).toHaveLength(0);
    const again = watchInterruptedRecording();
    expect(told).toHaveLength(1);
    expect(kept.size).toBe(0);
    useRecorderStore.setState({ phase: "recording", workspaceId, noteId });
    expect(kept.size).toBe(1);
    useRecorderStore.setState({ phase: "idle", workspaceId: null, noteId: null });
    expect(kept.size).toBe(0);
    again();
  } finally {
    unwatch();
  }
});
