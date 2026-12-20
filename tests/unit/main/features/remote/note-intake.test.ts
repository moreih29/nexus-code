import { describe, expect, test } from "bun:test";
import { RPC_METHODS, RpcErrorCode } from "../../../../../packages/remote-protocol/src";
import {
  NoteIntake,
  type NoteWrites,
  RECORDING_PART_WAIT_MS,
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
  const writes: NoteWrites = {
    create: async (workspaceId, title) => {
      if (workspaceId === "gone") throw new Error("no workspace gone");
      made.push(title);
      return { id: `n${made.length}00000`, title };
    },
    addRecording: async (_workspaceId, noteId, recording) => {
      saved.set(`${noteId}/${recording.id}`, recording);
    },
    hasRecording: async (_workspaceId, noteId, recordingId) => {
      if (noteId === "nmissing") throw Object.assign(new Error("no note"), { code: "not-found" });
      return saved.has(`${noteId}/${recordingId}`);
    },
  };
  return { writes, made, saved };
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
    expect(done).toEqual({ noteId: "n100000", recordingId: ID });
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
