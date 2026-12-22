import { expect, spyOn, test } from "bun:test";
import { notesApi } from "../../../../../src/renderer/services/notes/api";
import {
  applyStoredRecording,
  dropTranscript,
  flushPendingTranscripts,
  flushTranscript,
  loadTranscript,
  nameSpeaker,
  transcriptKey,
  updateTranscript,
} from "../../../../../src/renderer/services/notes/transcripts";
import { useWorkspacesStore } from "../../../../../src/renderer/state/stores/workspaces";
import type { TranscriptRecording } from "../../../../../src/shared/notes/transcript";
import { WorkspaceMetaSchema } from "../../../../../src/shared/types/workspace";

test("a task and its parent edit the same cached transcript", async () => {
  const parent = crypto.randomUUID();
  const task = crypto.randomUUID();
  const workspaces = useWorkspacesStore.getState().workspaces;
  const workspace = { name: "notes", rootPath: "/notes", pinned: false, tabs: [] };
  useWorkspacesStore.setState({
    workspaces: [
      WorkspaceMetaSchema.parse({ ...workspace, id: parent }),
      WorkspaceMetaSchema.parse({
        ...workspace,
        id: task,
        rootPath: "/notes-task",
        task: { parentId: parent, branch: "notes-task", worktreePath: "/notes-task" },
      }),
    ],
  });
  const recording: TranscriptRecording = {
    id: "rmhz00cc0abcd",
    startedAt: 1,
    language: "en",
    takes: [],
    speakers: {},
    lines: [{ speaker: "1", startMs: 0, endMs: 4000, text: "Existing transcript" }],
  };
  const added = { ...recording, id: "rmhz00cc0abce" };
  const read = spyOn(notesApi, "readTranscript").mockResolvedValue({
    version: 1,
    recordings: [recording],
  });
  const save = spyOn(notesApi, "saveTranscript").mockResolvedValue();
  try {
    await loadTranscript(task, "note");
    await loadTranscript(parent, "note");
    expect(read).toHaveBeenCalledTimes(1);
    expect(transcriptKey(task, "note")).toBe(transcriptKey(parent, "note"));
    updateTranscript(parent, "note", (file) => ({
      ...file,
      recordings: [...file.recordings, added],
    }));
    await flushTranscript(parent, "note");
    nameSpeaker(task, "note", recording.id, "1", "Pat");
    await flushTranscript(task, "note");

    expect((await loadTranscript(parent, "note")).recordings.map(({ id }) => id)).toEqual([
      recording.id,
      added.id,
    ]);
    expect(save).toHaveBeenLastCalledWith(
      task,
      "note",
      [
        expect.objectContaining({
          id: recording.id,
          after: expect.objectContaining({ speakers: { "1": "Pat" } }),
        }),
      ],
      false,
    );
  } finally {
    read.mockRestore();
    save.mockRestore();
    dropTranscript(task, "note");
    useWorkspacesStore.setState({ workspaces });
  }
});

test("a recording and its sound saved elsewhere show in an open transcript without a conflict", async () => {
  const workspace = crypto.randomUUID();
  const workspaces = useWorkspacesStore.getState().workspaces;
  useWorkspacesStore.setState({
    workspaces: [
      WorkspaceMetaSchema.parse({
        id: workspace,
        name: "notes",
        rootPath: "/notes",
        pinned: false,
        tabs: [],
      }),
    ],
  });
  const own: TranscriptRecording = {
    id: "rmhz00cc0abcd",
    startedAt: 1,
    language: "ko",
    takes: [],
    speakers: {},
    lines: [{ speaker: "1", startMs: 0, endMs: 4000, text: "회의 시작" }],
    speakerNumbers: { "1": "1" },
  };
  const phone: TranscriptRecording = {
    ...own,
    id: "rmhz00cc0abce",
    audioRemoved: true,
    recordedOn: "phone",
  };
  const take = {
    file: `recordings/${phone.id}-1.m4a`,
    offsetMs: 0,
    seconds: 4,
    pass: "none" as const,
  };
  const { audioRemoved: _removed, ...heard } = { ...phone, takes: [take] };
  const read = spyOn(notesApi, "readTranscript").mockResolvedValue({
    version: 1,
    recordings: [own],
  });
  const save = spyOn(notesApi, "saveTranscript").mockResolvedValue();
  try {
    await loadTranscript(workspace, "note");
    applyStoredRecording("note", phone);
    expect((await loadTranscript(workspace, "note")).recordings.map(({ id }) => id)).toEqual([
      own.id,
      phone.id,
    ]);
    await flushTranscript(workspace, "note");
    expect(save).not.toHaveBeenCalled();

    nameSpeaker(workspace, "note", phone.id, "1", "지현");
    applyStoredRecording("note", heard);
    const shown = (await loadTranscript(workspace, "note")).recordings[1];
    expect(shown?.takes).toEqual([take]);
    expect(shown?.audioRemoved).toBeUndefined();
    expect(shown?.speakers).toEqual({ "1": "지현" });
    await flushTranscript(workspace, "note");
    expect(save).toHaveBeenCalledTimes(1);
    const [edit] = save.mock.calls[0]?.[2] ?? [];
    expect(edit?.before?.takes).toEqual([take]);
    expect(edit?.before?.audioRemoved).toBeUndefined();
    expect(edit?.after?.speakers).toEqual({ "1": "지현" });
  } finally {
    read.mockRestore();
    save.mockRestore();
    dropTranscript(workspace, "note");
    useWorkspacesStore.setState({ workspaces });
  }
});

test("a recording saved elsewhere while the transcript is still loading is not lost", async () => {
  const workspace = crypto.randomUUID();
  const workspaces = useWorkspacesStore.getState().workspaces;
  useWorkspacesStore.setState({
    workspaces: [
      WorkspaceMetaSchema.parse({
        id: workspace,
        name: "notes",
        rootPath: "/notes",
        pinned: false,
        tabs: [],
      }),
    ],
  });
  const phone: TranscriptRecording = {
    id: "rmhz00cc0abcf",
    startedAt: 1,
    language: "ko",
    takes: [],
    speakers: {},
    lines: [{ speaker: "1", startMs: 0, endMs: 4000, text: "휴대폰 녹음" }],
    speakerNumbers: { "1": "1" },
    audioRemoved: true,
  };
  let answer: (file: { version: 1; recordings: TranscriptRecording[] }) => void = () => {};
  const read = spyOn(notesApi, "readTranscript").mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  try {
    const loaded = loadTranscript(workspace, "note");
    applyStoredRecording("note", phone);
    answer({ version: 1, recordings: [] });
    expect((await loaded).recordings.map(({ id }) => id)).toEqual([phone.id]);
  } finally {
    read.mockRestore();
    dropTranscript(workspace, "note");
    useWorkspacesStore.setState({ workspaces });
  }
});

test("a transcript that failed to load is read again the next time", async () => {
  const workspaceId = crypto.randomUUID();
  const recordings = [
    { id: "rmhz00cc0abcd", startedAt: 1, language: "en", takes: [], speakers: {}, lines: [] },
  ];
  const read = spyOn(notesApi, "readTranscript")
    .mockRejectedValueOnce(new Error("too many open files"))
    .mockResolvedValue({ version: 1, recordings });
  try {
    expect((await loadTranscript(workspaceId, "note")).recordings).toEqual([]);
    expect((await loadTranscript(workspaceId, "note")).recordings).toHaveLength(1);
  } finally {
    read.mockRestore();
    dropTranscript(workspaceId, "note");
  }
});

test("a transcript changed in another window is merged and saved again", async () => {
  const workspaceId = crypto.randomUUID();
  const recording: TranscriptRecording = {
    id: "rmhz00cc0abcd",
    startedAt: 1,
    language: "en",
    takes: [],
    speakers: {},
    lines: [{ speaker: "1", startMs: 0, endMs: 4000, text: "Hello" }],
  };
  const lines = [{ speaker: "1", startMs: 0, endMs: 4000, text: "Hello there" }];
  const read = spyOn(notesApi, "readTranscript")
    .mockResolvedValueOnce({ version: 1, recordings: [recording] })
    .mockResolvedValue({ version: 1, recordings: [{ ...recording, lines }] });
  const save = spyOn(notesApi, "saveTranscript")
    .mockRejectedValueOnce(Object.assign(new Error("changed"), { kind: "conflict" }))
    .mockResolvedValue();
  try {
    await loadTranscript(workspaceId, "note");
    nameSpeaker(workspaceId, "note", recording.id, "1", "Pat");
    expect(await flushPendingTranscripts()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    const [shown] = (await loadTranscript(workspaceId, "note")).recordings;
    expect(shown).toMatchObject({ speakers: { "1": "Pat" }, lines: [{ text: "Hello there" }] });
    expect(save.mock.calls[1]?.[2]).toEqual([
      {
        id: recording.id,
        before: expect.objectContaining({
          speakers: {},
          lines: [expect.objectContaining(lines[0])],
        }),
        after: shown,
      },
    ]);
  } finally {
    dropTranscript(workspaceId, "note");
    read.mockRestore();
    save.mockRestore();
  }
});

test("a transcript that could not be saved stays waiting and is saved the next time", async () => {
  const workspaceId = crypto.randomUUID();
  const read = spyOn(notesApi, "readTranscript").mockResolvedValue({ version: 1, recordings: [] });
  const save = spyOn(notesApi, "saveTranscript")
    .mockRejectedValueOnce(new Error("disk full"))
    .mockResolvedValue();
  const recording: TranscriptRecording = {
    id: "rmhz00cc0abcd",
    startedAt: 1,
    language: "en",
    takes: [],
    speakers: {},
    lines: [],
  };
  try {
    await loadTranscript(workspaceId, "note");
    updateTranscript(workspaceId, "note", (file) => ({ ...file, recordings: [recording] }));
    expect(await flushPendingTranscripts()).toBe(false);
    expect(await flushPendingTranscripts()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(await flushPendingTranscripts()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  } finally {
    dropTranscript(workspaceId, "note");
    read.mockRestore();
    save.mockRestore();
  }
});
