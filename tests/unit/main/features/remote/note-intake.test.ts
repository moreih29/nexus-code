import { describe, expect, test } from "bun:test";
import { RPC_METHODS, RpcErrorCode } from "../../../../../packages/remote-protocol/src";
import { NoteError } from "../../../../../src/main/features/notes/store";
import {
  addTakeAudio,
  deleteNote,
  NoteIntake,
  type NoteWrites,
  RECORDING_PART_WAIT_MS,
  type ReceivedTakeAudio,
  receivedRecording,
} from "../../../../../src/main/features/remote/note-intake";
import { RpcFailure } from "../../../../../src/main/features/remote/room";
import {
  recordingMs,
  type TranscriptRecording,
  TranscriptRecordingSchema,
} from "../../../../../src/shared/notes/transcript";

const ID = "rabc1234ef01";
const line = (speaker: string, startMs: number, text = "말") => ({
  speaker,
  startMs,
  endMs: startMs + 900,
  text,
});

function notes() {
  const made: string[] = [];
  const saved = new Map<string, TranscriptRecording>();
  const sounds: ReceivedTakeAudio[] = [];
  const removed: string[] = [];
  const writes: NoteWrites = {
    create: async (workspaceId, title) => {
      if (workspaceId === "gone") throw new Error("no workspace gone");
      made.push(title);
      return { id: `n${made.length}00000`, title };
    },
    addRecording: async (_workspaceId, noteId, recording) => {
      saved.set(`${noteId}/${recording.id}`, recording);
    },
    recordingLines: async (_workspaceId, noteId, recordingId) => {
      if (noteId === "nmissing") throw Object.assign(new Error("no note"), { code: "not-found" });
      return saved.get(`${noteId}/${recordingId}`)?.lines.length;
    },
    addTakeAudio: async (_workspaceId, noteId, audio) => {
      if (noteId === "nmissing") throw new NoteError("not-found", "no note");
      if (audio.offset > 0) {
        throw new NoteError("bad-request", "gap", { take: audio.take, received: 0 });
      }
      sounds.push(audio);
      return audio.offset + audio.data.length;
    },
    remove: async (workspaceId, noteId) => {
      if (workspaceId === "gone") throw new Error("no workspace gone");
      if (noteId === "nmissing") throw new NoteError("not-found", "no note");
      if (noteId === "bad/id") throw new NoteError("bad-request", "not a note id");
      if (noteId === "nbusy00") throw new Error("disk full");
      removed.push(noteId);
    },
  };
  return { writes, made, saved, sounds, removed };
}

const part = (seq: number, last: boolean, lines = [line("1", seq * 1000)]) => ({
  workspaceId: "w1",
  noteId: "n100000",
  recording: { id: ID, startedAt: 5000, language: "ko" },
  seq,
  last,
  lines,
});

async function code(run: Promise<unknown>): Promise<number | undefined> {
  try {
    await run;
  } catch (error) {
    if (error instanceof RpcFailure) return error.code;
    throw error;
  }
  return undefined;
}

describe("notes.create", () => {
  test("makes one note for a key sent twice", async () => {
    const { writes, made } = notes();
    const intake = new NoteIntake();
    const args = { workspaceId: "w1", title: " 주간 회의 ", key: "key-0001" };
    const first = await intake.create(writes, "phone", args);
    expect(await intake.create(writes, "phone", args)).toEqual(first);
    expect(made).toEqual(["주간 회의"]);
    await intake.create(writes, "phone", { ...args, key: "key-0002" });
    await intake.create(writes, "tablet", args);
    expect(made).toHaveLength(3);
  });

  test("answers a missing workspace as not found, and forgets the failed key", async () => {
    const { writes } = notes();
    const intake = new NoteIntake();
    const args = { workspaceId: "gone", key: "key-0001" };
    await expect(intake.create(writes, "phone", args)).rejects.toMatchObject({
      data: { missing: "workspace" },
    });
    await expect(
      deleteNote(writes, { workspaceId: "w1", noteId: "nmissing" }),
    ).rejects.toMatchObject({ data: { missing: "note" } });
    expect(await code(intake.create(writes, "phone", args))).toBe(RpcErrorCode.NotFound);
    expect(await code(intake.create(writes, "phone", args))).toBe(RpcErrorCode.NotFound);
  });
});

describe("notes.recording.add", () => {
  test("saves a recording sent in parts once the last one arrives", async () => {
    const { writes, saved } = notes();
    const intake = new NoteIntake();
    await intake.addRecording(writes, "phone", "홍길동의 휴대폰", part(0, false));
    expect(saved.size).toBe(0);
    const done = await intake.addRecording(writes, "phone", "홍길동의 휴대폰", part(1, true));
    expect(done).toEqual({ noteId: "n100000", recordingId: ID, lines: 2 });
    const recording = saved.get(`n100000/${ID}`);
    expect(recording?.lines.map((l) => l.startMs)).toEqual([0, 1000]);
    expect(recording).toMatchObject({
      startedAt: 5000,
      language: "ko",
      takes: [],
      audioRemoved: true,
      recordedOn: "홍길동의 휴대폰",
    });
    expect(TranscriptRecordingSchema.safeParse(recording).success).toBe(true);
  });

  test("answers a recording it already has without changing it", async () => {
    const { writes, saved } = notes();
    const intake = new NoteIntake();
    await intake.addRecording(writes, "phone", undefined, part(0, true));
    const kept = saved.get(`n100000/${ID}`);
    await intake.addRecording(writes, "phone", undefined, part(3, false, [line("9", 1, "다름")]));
    await intake.addRecording(writes, "phone", undefined, part(0, true, [line("9", 1, "다름")]));
    expect(saved.get(`n100000/${ID}`)).toBe(kept);
    const longer = part(0, true, [line("1", 0), line("1", 1000), line("1", 2000)]);
    expect(await intake.addRecording(writes, "phone", undefined, longer)).toMatchObject({
      lines: 1,
    });
  });

  test("takes a recording of sound alone when told so", async () => {
    const { writes, saved } = notes();
    const sound = part(0, true, []);
    const recording = { ...sound.recording, durationMs: 60_000, audioOnly: true };
    expect(
      await new NoteIntake().addRecording(writes, "phone", undefined, { ...sound, recording }),
    ).toMatchObject({ lines: 0 });
    expect(saved.get(`n100000/${ID}`)).toMatchObject({
      lines: [],
      durationMs: 60_000,
      audioRemoved: true,
      skipSummary: true,
    });
  });

  test("refuses a part out of order and takes the recording again from part 0", async () => {
    const { writes, saved } = notes();
    const intake = new NoteIntake();
    expect(await code(intake.addRecording(writes, "phone", undefined, part(1, true)))).toBe(
      RpcErrorCode.InvalidParams,
    );
    await intake.addRecording(writes, "phone", undefined, part(0, false));
    expect(await code(intake.addRecording(writes, "phone", undefined, part(2, true)))).toBe(
      RpcErrorCode.InvalidParams,
    );
    await intake.addRecording(writes, "phone", undefined, part(0, false));
    await intake.addRecording(writes, "phone", undefined, part(1, true));
    expect(saved.get(`n100000/${ID}`)?.lines).toHaveLength(2);
  });

  test("drops parts that waited too long for the rest", async () => {
    const { writes } = notes();
    let now = 1000;
    const intake = new NoteIntake(() => now);
    await intake.addRecording(writes, "phone", undefined, part(0, false));
    now += RECORDING_PART_WAIT_MS + 1;
    expect(await code(intake.addRecording(writes, "phone", undefined, part(1, true)))).toBe(
      RpcErrorCode.InvalidParams,
    );
  });

  test("keeps one device's parts apart from another's", async () => {
    const { writes } = notes();
    const intake = new NoteIntake();
    await intake.addRecording(writes, "phone", undefined, part(0, false));
    expect(await code(intake.addRecording(writes, "tablet", undefined, part(1, true)))).toBe(
      RpcErrorCode.InvalidParams,
    );
  });

  test("answers a missing note as not found and an empty recording as invalid", async () => {
    const { writes } = notes();
    const intake = new NoteIntake();
    expect(
      await code(
        intake.addRecording(writes, "phone", undefined, { ...part(0, true), noteId: "nmissing" }),
      ),
    ).toBe(RpcErrorCode.NotFound);
    expect(await code(intake.addRecording(writes, "phone", undefined, part(0, true, [])))).toBe(
      RpcErrorCode.InvalidParams,
    );
  });
});

describe("receivedRecording", () => {
  test("orders lines by time and dates a recording without a start from its length", () => {
    const recording = receivedRecording(
      { id: ID, durationMs: 60_000, skipSummary: true },
      [line("2.1", 4000), line("1", 0)],
      undefined,
      100_000,
    );
    expect(recording.lines.map((l) => l.speaker)).toEqual(["1", "2.1"]);
    expect(recording.speakerNumbers).toEqual({ "1": "1", "2.1": "2" });
    expect(recording.startedAt).toBe(40_000);
    expect(recording.durationMs).toBe(60_000);
    expect(recordingMs(recording)).toBe(60_000);
    expect(recording.skipSummary).toBe(true);
    expect(recording.recordedOn).toBeUndefined();
  });
});

describe("the protocol's shapes", () => {
  test("take a recording id in the serving device's form only", () => {
    const params = RPC_METHODS["notes.recording.add"].params;
    expect(params.safeParse(part(0, true)).success).toBe(true);
    expect(params.safeParse({ ...part(0, true), recording: { id: "../x" } }).success).toBe(false);
    expect(
      RPC_METHODS["notes.create"].params.safeParse({ workspaceId: "w1", key: "short" }).success,
    ).toBe(false);
  });
});

describe("addTakeAudio", () => {
  const audio = (data: string, more: Record<string, unknown> = {}) => ({
    workspaceId: "w1",
    noteId: "n100000",
    recordingId: ID,
    takes: 1,
    take: 0,
    offsetMs: 0,
    seconds: 3,
    mediaType: "audio/mp4" as const,
    size: 3,
    offset: 0,
    data,
    last: true,
    ...more,
  });

  test("hands the decoded part to the note and answers the bytes it has", async () => {
    const { writes, sounds } = notes();
    expect(await addTakeAudio(writes, audio("AQID"))).toEqual({ received: 3 });
    expect([...(sounds[0]?.data ?? [])]).toEqual([1, 2, 3]);
    expect(sounds[0]).toMatchObject({ recordingId: ID, take: 0, size: 3, last: true });
  });

  test("refuses a part that is not strict base64", async () => {
    const { writes, sounds } = notes();
    expect(await code(addTakeAudio(writes, audio("AQI D")))).toBe(RpcErrorCode.InvalidParams);
    expect(await code(addTakeAudio(writes, audio("AQJ=")))).toBe(RpcErrorCode.InvalidParams);
    expect(sounds).toEqual([]);
  });

  test("says where to go on, and that a missing note is not found", async () => {
    const { writes } = notes();
    try {
      await addTakeAudio(writes, audio("AQID", { offset: 2 }));
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(RpcFailure);
      expect(error).toMatchObject({
        code: RpcErrorCode.InvalidParams,
        data: { take: 0, received: 0 },
      });
    }
    expect(await code(addTakeAudio(writes, audio("AQID", { noteId: "nmissing" })))).toBe(
      RpcErrorCode.NotFound,
    );
  });

  test("the protocol takes AAC in MP4 only, within the take limits", () => {
    const params = RPC_METHODS["notes.recording.audio"].params;
    expect(params.safeParse(audio("AQID")).success).toBe(true);
    expect(params.safeParse(audio("AQID", { mediaType: "audio/webm" })).success).toBe(false);
    expect(params.safeParse(audio("AQID", { takes: 1000 })).success).toBe(false);
    expect(params.safeParse(audio("AQID", { take: 999 })).success).toBe(false);
    expect(params.safeParse(audio("AQID", { size: 90 * 1024 * 1024 + 1 })).success).toBe(false);
  });
});

describe("deleteNote", () => {
  test("deletes the note and answers nothing more", async () => {
    const { writes, removed } = notes();
    expect(await deleteNote(writes, { workspaceId: "w1", noteId: "n100000" })).toEqual({});
    expect(removed).toEqual(["n100000"]);
  });

  test("a note or workspace that is gone is not found, a bad id is refused", async () => {
    const { writes, removed } = notes();
    expect(await code(deleteNote(writes, { workspaceId: "w1", noteId: "nmissing" }))).toBe(
      RpcErrorCode.NotFound,
    );
    expect(await code(deleteNote(writes, { workspaceId: "gone", noteId: "n100000" }))).toBe(
      RpcErrorCode.NotFound,
    );
    expect(await code(deleteNote(writes, { workspaceId: "w1", noteId: "bad/id" }))).toBe(
      RpcErrorCode.InvalidParams,
    );
    expect(await code(deleteNote(writes, { workspaceId: "w1", noteId: "nbusy00" }))).toBe(
      RpcErrorCode.Unavailable,
    );
    expect(removed).toEqual([]);
  });

  test("the protocol takes a note id of 1 to 64 characters", () => {
    const params = RPC_METHODS["notes.delete"].params;
    expect(params.safeParse({ workspaceId: "w1", noteId: "n100000" }).success).toBe(true);
    expect(params.safeParse({ workspaceId: "w1", noteId: "" }).success).toBe(false);
    expect(params.safeParse({ workspaceId: "w1", noteId: "n".repeat(65) }).success).toBe(false);
  });
});
