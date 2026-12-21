import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { NotesStore } from "../../../../../src/main/features/notes/store";
import {
  AUDIO_PART_KEEP_MS,
  type TakeAudioPart,
} from "../../../../../src/main/features/notes/take-audio";
import type { TranscriptRecording } from "../../../../../src/shared/notes/transcript";
import type { NoteLocation } from "../../../../../src/shared/notes/types";

const here: NoteLocation = {
  key: "local:/Users/me/ws",
  kind: "local",
  path: "/Users/me/ws",
  label: "ws",
};
const ID = "rmhz00aa0abcd";

let root: string;
let store: NotesStore;
let noteId: string;
let noteDir: string;

const received: TranscriptRecording = {
  id: ID,
  startedAt: 1,
  language: "ko",
  takes: [],
  speakers: {},
  lines: [
    { speaker: "1", startMs: 0, endMs: 2000, text: "시작할게요" },
    { speaker: "2.1", startMs: 61_000, endMs: 63_000, text: "다시 왔어요" },
  ],
  audioRemoved: true,
  recordedOn: "phone",
};

function mp4(size: number, fill: number): Uint8Array {
  const bytes = new Uint8Array(size).fill(fill);
  bytes.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
  return bytes;
}

function part(take: number, file: Uint8Array, offset: number, end: number): TakeAudioPart {
  return {
    recordingId: ID,
    takes: 2,
    take,
    offsetMs: take === 0 ? 0 : 60_000,
    seconds: 60,
    size: file.length,
    offset,
    data: file.subarray(offset, end),
    last: end === file.length,
  };
}

async function recording(): Promise<TranscriptRecording | undefined> {
  return (await store.readTranscript(here, noteId)).recordings.find((r) => r.id === ID);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "take-audio-"));
  store = new NotesStore(path.join(root, "notes"));
  const note = await store.create(here, "회의");
  noteId = note.id;
  noteDir = note.dir;
  await store.editTranscript(here, noteId, [{ id: ID, after: received }]);
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("the sound of a recording from another device", () => {
  test("takes arrive in parts and the recording gets its sound when the last one is in", async () => {
    const first = mp4(10, 1);
    const second = mp4(12, 2);
    expect((await store.receiveTakeAudio(here, noteId, part(0, first, 0, 6))).received).toBe(6);
    expect((await store.receiveTakeAudio(here, noteId, part(0, first, 0, 6))).received).toBe(6);
    const done = await store.receiveTakeAudio(here, noteId, part(0, first, 6, 10));
    expect(done.received).toBe(10);
    expect(done.recording?.audioRemoved).toBe(true);
    expect(done.recording?.takes).toEqual([
      { file: `recordings/${ID}-1.m4a`, offsetMs: 0, seconds: 60, pass: "none" },
    ]);
    expect((await store.receiveTakeAudio(here, noteId, part(0, first, 6, 10))).received).toBe(10);

    const last = await store.receiveTakeAudio(here, noteId, part(1, second, 0, 12));
    expect(last.received).toBe(12);
    const saved = await recording();
    expect(saved?.audioRemoved).toBeUndefined();
    expect(saved?.takes.map((t) => [t.file, t.offsetMs])).toEqual([
      [`recordings/${ID}-1.m4a`, 0],
      [`recordings/${ID}-2.m4a`, 60_000],
    ]);
    expect([...(await fs.readFile(path.join(noteDir, `recordings/${ID}-2.m4a`)))]).toEqual([
      ...second,
    ]);
    expect((await fs.readdir(path.join(noteDir, "recordings"))).sort()).toEqual([
      `${ID}-1.m4a`,
      `${ID}-2.m4a`,
    ]);
    expect((await store.receiveTakeAudio(here, noteId, part(1, second, 0, 12))).received).toBe(12);
  });

  test("a gap, a take out of turn or a new size says where to go on", async () => {
    const first = mp4(10, 1);
    await store.receiveTakeAudio(here, noteId, part(0, first, 0, 4));
    await expect(store.receiveTakeAudio(here, noteId, part(0, first, 6, 10))).rejects.toMatchObject(
      {
        code: "bad-request",
        data: { take: 0, received: 4 },
      },
    );
    await expect(
      store.receiveTakeAudio(here, noteId, part(1, mp4(8, 2), 0, 8)),
    ).rejects.toMatchObject({ code: "bad-request", data: { take: 0, received: 4 } });
    const bigger = mp4(14, 1);
    await expect(store.receiveTakeAudio(here, noteId, part(0, bigger, 4, 8))).rejects.toMatchObject(
      { code: "bad-request", data: { take: 0, received: 0 } },
    );
    await expect(
      store.receiveTakeAudio(here, noteId, { ...part(0, bigger, 0, 8), last: true }),
    ).rejects.toMatchObject({ code: "bad-request", data: { take: 0, received: 0 } });
    expect((await store.receiveTakeAudio(here, noteId, part(0, bigger, 0, 14))).received).toBe(14);
  });

  test("a file that is not MP4 is dropped and sent again from the start", async () => {
    const webm = new Uint8Array(10).fill(7);
    await expect(store.receiveTakeAudio(here, noteId, part(0, webm, 0, 10))).rejects.toMatchObject({
      code: "bad-request",
      data: { take: 0, received: 0 },
    });
    expect(await fs.readdir(path.join(noteDir, "recordings"))).toEqual([]);
    expect((await recording())?.takes).toEqual([]);
  });

  test("a part that was saved but not answered finishes the take when it comes again", async () => {
    const first = mp4(10, 1);
    await fs.mkdir(path.join(noteDir, "recordings"), { recursive: true });
    await fs.writeFile(path.join(noteDir, `recordings/${ID}-1.10.part`), first);
    const again = await store.receiveTakeAudio(here, noteId, part(0, first, 6, 10));
    expect(again.received).toBe(10);
    expect((await recording())?.takes).toHaveLength(1);
  });

  test("a missing recording, or one whose sound its user removed, is not found", async () => {
    await expect(
      store.receiveTakeAudio(here, noteId, {
        ...part(0, mp4(10, 1), 0, 10),
        recordingId: "rmhz00bb0abcd",
      }),
    ).rejects.toMatchObject({ code: "not-found" });
    await store.receiveTakeAudio(here, noteId, part(0, mp4(10, 1), 0, 10));
    await store.removeRecording(here, noteId, ID);
    await expect(
      store.receiveTakeAudio(here, noteId, part(1, mp4(8, 2), 0, 8)),
    ).rejects.toMatchObject({ code: "not-found" });
    await expect(
      store.receiveTakeAudio(here, noteId, part(0, mp4(10, 1), 0, 10)),
    ).rejects.toMatchObject({ code: "not-found" });
  });

  test("an edit made before the sound came keeps the sound", async () => {
    const before = await recording();
    if (!before) throw new Error("missing recording");
    await store.receiveTakeAudio(here, noteId, part(0, mp4(10, 1), 0, 10));
    await store.receiveTakeAudio(here, noteId, part(1, mp4(8, 2), 0, 8));
    const after = { ...before, speakers: { "1": "지현" } };
    await store.editTranscript(here, noteId, [{ id: ID, before, after }]);
    const saved = await recording();
    expect(saved?.speakers).toEqual({ "1": "지현" });
    expect(saved?.takes).toHaveLength(2);
    expect(saved?.audioRemoved).toBeUndefined();
    await expect(
      store.editTranscript(here, noteId, [
        { id: ID, before, after: { ...before, speakers: { "1": "민수" } } },
      ]),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  test("parts left for a week are swept, newer ones stay", async () => {
    const folder = path.join(noteDir, "recordings");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, `${ID}-1.10.part`), "old");
    await fs.writeFile(path.join(folder, `${ID}-2.10.part`), "new");
    await fs.writeFile(path.join(folder, `${ID}-1.m4a`), "kept");
    const old = new Date(Date.now() - AUDIO_PART_KEEP_MS - 60_000);
    await fs.utimes(path.join(folder, `${ID}-1.10.part`), old, old);
    await fs.utimes(path.join(folder, `${ID}-1.m4a`), old, old);
    expect(await store.dropStaleAudioParts()).toBe(1);
    expect((await fs.readdir(folder)).sort()).toEqual([`${ID}-1.m4a`, `${ID}-2.10.part`]);
  });
});
