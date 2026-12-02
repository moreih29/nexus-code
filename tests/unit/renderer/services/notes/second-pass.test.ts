import { expect, mock, spyOn, test } from "bun:test";
import { notesApi } from "../../../../../src/renderer/services/notes/api";
import {
  canSecondPass,
  runSecondPass,
  summarizeIfSettled,
} from "../../../../../src/renderer/services/notes/second-pass";
import {
  dropTranscript,
  loadTranscript,
  updateRecording,
} from "../../../../../src/renderer/services/notes/transcripts";
import * as voicePrint from "../../../../../src/renderer/services/notes/voice-print";
import { useNoteSummarySettings } from "../../../../../src/renderer/state/stores/note-summary";
import type { TranscriptRecording } from "../../../../../src/shared/notes/transcript";

const workspaceId = "second-pass";
const noteId = "notes";
const line = { speaker: "1", startMs: 0, endMs: 5000, text: "Live transcript" };
const recording: TranscriptRecording = {
  id: "rmhz00cc0abcd",
  startedAt: 0,
  language: "en",
  lines: [line],
  takes: [
    {
      file: "recordings/rmhz00cc0abcd-1.webm",
      seconds: 10,
      offsetMs: 0,
      pass: "pending",
      transcriptionId: "job",
    },
  ],
  speakers: {},
};

test("retains a second-pass job when saving fails and discards it only after a successful retry", async () => {
  const savedWindow = globalThis.window;
  const drop = mock(() => {});
  globalThis.window = {
    ipc: {
      async call(_channel: string, method: string) {
        if (method === "voiceTranscription") {
          return {
            status: "done",
            id: "job",
            seconds: 10,
            segments: [{ ...line, text: "Improved transcript" }],
          };
        }
        if (method === "voiceTranscriptionDrop") drop();
      },
    },
  } as unknown as typeof window;
  const read = spyOn(notesApi, "readTranscript").mockResolvedValue({
    version: 1,
    recordings: [recording],
  });
  const save = spyOn(notesApi, "saveTranscript")
    .mockRejectedValueOnce(new Error("disk write failed"))
    .mockImplementation(async (_workspaceId, _noteId, edits) => {
      expect(drop).not.toHaveBeenCalled();
      expect(edits[0]?.after).toMatchObject({
        takes: [{ pass: "done" }],
        lines: [{ text: "Improved transcript" }],
      });
    });
  try {
    await runSecondPass(workspaceId, noteId, recording.id);
    expect(drop).not.toHaveBeenCalled();
    expect((await loadTranscript(workspaceId, noteId)).recordings[0]).toMatchObject({
      takes: [{ pass: "pending", transcriptionId: "job" }],
      lines: [line],
    });

    await runSecondPass(workspaceId, noteId, recording.id);
    expect(drop).toHaveBeenCalledTimes(1);
    const completed = (await loadTranscript(workspaceId, noteId)).recordings[0];
    expect(completed?.takes[0]?.pass).toBe("done");
    expect(completed?.takes[0]?.transcriptionId).toBeUndefined();
  } finally {
    save.mockRestore();
    read.mockRestore();
    globalThis.window = savedWindow;
    dropTranscript(workspaceId, noteId);
  }
});

test("reports an empty second pass as an error while retaining the live transcript", async () => {
  const savedWindow = globalThis.window;
  globalThis.window = {
    ipc: {
      async call(_channel: string, method: string) {
        if (method === "voiceTranscription")
          return { status: "done", id: "job", seconds: 10, segments: [] };
      },
    },
  } as unknown as typeof window;
  const read = spyOn(notesApi, "readTranscript").mockResolvedValue({
    version: 1,
    recordings: [recording],
  });
  const save = spyOn(notesApi, "saveTranscript").mockResolvedValue();
  try {
    await runSecondPass(workspaceId, noteId, recording.id);
    expect((await loadTranscript(workspaceId, noteId)).recordings[0]).toMatchObject({
      takes: [{ pass: "error" }],
      lines: [line],
    });
  } finally {
    save.mockRestore();
    read.mockRestore();
    globalThis.window = savedWindow;
    dropTranscript(workspaceId, noteId);
  }
});

const longLines = [0, 10_000, 20_000].map((startMs) => ({
  ...line,
  startMs,
  endMs: startMs + 10_000,
}));

test("automatically summarizes a resumed pass only after its refined transcript is saved", async () => {
  const savedWindow = globalThis.window;
  const previousSettings = useNoteSummarySettings.getState();
  const polled = Promise.withResolvers<void>();
  const pass = Promise.withResolvers<unknown>();
  const writing = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<void>();
  globalThis.window = {
    ipc: {
      async call(_channel: string, method: string) {
        if (method === "voiceTranscription") {
          polled.resolve();
          return pass.promise;
        }
      },
    },
  } as unknown as typeof window;
  useNoteSummarySettings.setState({ enabled: true });
  const read = spyOn(notesApi, "readTranscript").mockResolvedValue({
    version: 1,
    recordings: [{ ...recording, takes: [{ ...recording.takes[0], seconds: 30 }] }],
  });
  const save = spyOn(notesApi, "saveTranscript").mockImplementation(async (_ws, _id, edits) => {
    expect(edits[0]?.after?.takes[0]?.pass).toBe("done");
    expect(edits[0]?.after?.lines.map(({ text }) => text)).toEqual(["First", "Second", "Third"]);
    writing.resolve();
    await saved.promise;
  });
  const summarize = spyOn(notesApi, "summarize").mockResolvedValue(null);
  const run = runSecondPass(workspaceId, noteId, recording.id);
  try {
    await polled.promise;
    expect(summarize).not.toHaveBeenCalled();
    pass.resolve({
      status: "done",
      id: "job",
      seconds: 30,
      segments: longLines.map((segment, index) => ({
        ...segment,
        text: ["First", "Second", "Third"][index],
      })),
    });
    await writing.promise;
    expect(summarize).not.toHaveBeenCalled();
    saved.resolve();
    await run;
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(summarize).toHaveBeenCalledWith(workspaceId, noteId, recording.id, "auto");
  } finally {
    pass.resolve(null);
    saved.resolve();
    await run;
    summarize.mockRestore();
    save.mockRestore();
    read.mockRestore();
    useNoteSummarySettings.setState(previousSettings, true);
    globalThis.window = savedWindow;
    dropTranscript(workspaceId, noteId);
  }
});

test.each([
  [true, 30_000, 3, 1],
  [true, 29_999, 3, 1],
  [true, 30_000, 2, 1],
  [false, 30_000, 3, 0],
] as const)("without a second pass (enabled=%s, ms=%i, rows=%i), requests %i automatic summaries", async (enabled, ms, rows, expected) => {
  const previousSettings = useNoteSummarySettings.getState();
  useNoteSummarySettings.setState({ enabled });
  const read = spyOn(notesApi, "readTranscript").mockResolvedValue({
    version: 1,
    recordings: [
      {
        ...recording,
        lines: longLines.map((segment, index) => ({
          ...segment,
          endMs: Math.min(segment.endMs, ms),
          text: index < rows ? segment.text : " ",
        })),
        takes: [
          {
            ...recording.takes[0],
            seconds: ms / 1000,
            pass: "none",
            transcriptionId: undefined,
            token: "for-refinement",
          },
        ],
      },
    ],
  });
  const summarize = spyOn(notesApi, "summarize").mockResolvedValue(null);
  try {
    await runSecondPass(workspaceId, noteId, recording.id, false);
    expect(summarize).toHaveBeenCalledTimes(expected);
  } finally {
    summarize.mockRestore();
    read.mockRestore();
    useNoteSummarySettings.setState(previousSettings, true);
    dropTranscript(workspaceId, noteId);
  }
});

test("waits for the speaker count before summarizing a recording whose speakers look split", async () => {
  const previousSettings = useNoteSummarySettings.getState();
  useNoteSummarySettings.setState({ enabled: true });
  const split: TranscriptRecording = {
    ...recording,
    participantCount: "auto",
    lines: ["1", "2", "3", "4", "5"].map((speaker, index) => ({
      speaker,
      startMs: index * 10_000,
      endMs: index * 10_000 + 9_000,
      text: `Line ${index}`,
    })),
    takes: [
      {
        ...recording.takes[0],
        seconds: 50,
        pass: "none",
        transcriptionId: undefined,
        token: "for-refinement",
      },
    ],
  };
  const read = spyOn(notesApi, "readTranscript").mockResolvedValue({
    version: 1,
    recordings: [split],
  });
  const save = spyOn(notesApi, "saveTranscript").mockResolvedValue(undefined as never);
  const prints = spyOn(voicePrint, "voicePrintAvailable").mockResolvedValue(true);
  const summarize = spyOn(notesApi, "summarize").mockResolvedValue(null);
  try {
    await runSecondPass(workspaceId, noteId, recording.id, false);
    expect(summarize).not.toHaveBeenCalled();
    updateRecording(workspaceId, noteId, recording.id, (r) => ({
      ...r,
      speakerPromptDismissed: true,
    }));
    await summarizeIfSettled(workspaceId, noteId, recording.id);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(summarize).toHaveBeenCalledWith(workspaceId, noteId, recording.id, "auto");
  } finally {
    summarize.mockRestore();
    prints.mockRestore();
    save.mockRestore();
    read.mockRestore();
    useNoteSummarySettings.setState(previousSettings, true);
    dropTranscript(workspaceId, noteId);
  }
});

test.each([
  [4.9, false],
  [5, true],
  [60, true],
])("a take of %d seconds with a token goes to a second pass: %p", async (seconds, sent) => {
  const savedWindow = globalThis.window;
  const transcribe = mock(() => ({ status: "failed", reason: "failed", message: "stop here" }));
  globalThis.window = {
    ipc: {
      async call(_channel: string, method: string) {
        if (method === "voiceTranscribe") return transcribe();
      },
    },
  } as unknown as typeof window;
  const take = {
    file: "recordings/rmhz00cc0abcd-1.webm",
    seconds,
    offsetMs: 0,
    pass: "none" as const,
    token: "from-ready",
  };
  expect(canSecondPass({ takes: [take] })).toBe(sent);
  const read = spyOn(notesApi, "readTranscript").mockResolvedValue({
    version: 1,
    recordings: [{ ...recording, takes: [take] }],
  });
  const save = spyOn(notesApi, "saveTranscript").mockResolvedValue(undefined as never);
  try {
    await runSecondPass(workspaceId, noteId, recording.id);
    expect(transcribe).toHaveBeenCalledTimes(sent ? 1 : 0);
  } finally {
    save.mockRestore();
    read.mockRestore();
    globalThis.window = savedWindow;
    dropTranscript(workspaceId, noteId);
  }
});
