import { promises as fs } from "node:fs";
import * as path from "node:path";
import type {
  TranscriptFile,
  TranscriptRecording,
  TranscriptTake,
} from "../../../shared/notes/transcript";
import { NOTE_DIRS, NOTE_ID_RE } from "../../../shared/notes/types";
import { NoteError, readdirSafe } from "./store-support";
import { sameRecording } from "./store-transcript";

export const AUDIO_PART_KEEP_MS = 7 * 24 * 60 * 60_000;

export const AUDIO_PART_SWEEP_MS = 6 * 60 * 60_000;

const PART_SUFFIX = ".part";

export interface TakeAudioPart {
  recordingId: string;
  takes: number;
  take: number;
  offsetMs: number;
  seconds: number;
  size: number;
  offset: number;
  data: Uint8Array;
  last: boolean;
}

export interface TakeAudioReceived {
  received: number;
  recording?: TranscriptRecording;
}

export function receivedTakeFile(recordingId: string, take: number): string {
  return `${NOTE_DIRS.recordings}/${recordingId}-${take + 1}.m4a`;
}

function refused(take: number, received: number, message: string): NoteError {
  return new NoteError("bad-request", message, { take, received });
}

async function sizeOfFile(file: string): Promise<number | null> {
  const stat = await fs.stat(file).catch(() => null);
  return stat?.isFile() ? stat.size : null;
}

async function isMp4(file: string): Promise<boolean> {
  const handle = await fs.open(file, "r");
  try {
    const head = Buffer.alloc(8);
    const { bytesRead } = await handle.read(head, 0, 8, 0);
    return bytesRead === 8 && head.subarray(4, 8).toString("latin1") === "ftyp";
  } finally {
    await handle.close();
  }
}

export async function receiveTakeAudio(
  dir: string,
  file: TranscriptFile,
  part: TakeAudioPart,
  save: (next: TranscriptFile) => Promise<void>,
): Promise<TakeAudioReceived> {
  const recording = file.recordings.find((r) => r.id === part.recordingId);
  if (!recording) throw new NoteError("not-found", `no recording ${part.recordingId}`);
  if (!recording.audioRemoved) {
    const kept = recording.takes[part.take];
    return { received: (kept && (await sizeOfFile(path.join(dir, kept.file)))) ?? part.size };
  }
  const stored = recording.takes.length;
  const kept = await Promise.all(recording.takes.map((t) => sizeOfFile(path.join(dir, t.file))));
  if (stored >= part.takes || kept.some((size) => !size)) {
    throw new NoteError("not-found", `the sound of recording ${recording.id} was removed`);
  }
  if (part.take < stored) return { received: kept[part.take] ?? part.size };
  const folder = path.join(dir, NOTE_DIRS.recordings);
  const prefix = `${recording.id}-${stored + 1}.`;
  const partials = (await readdirSafe(folder)).filter(
    (name) => name.startsWith(prefix) && name.endsWith(PART_SUFFIX),
  );
  if (part.take > stored) {
    const have = partials[0] ? await sizeOfFile(path.join(folder, partials[0])) : null;
    throw refused(stored, have ?? 0, `take ${stored + 1} of the recording is not complete yet`);
  }
  const name = `${prefix}${part.size}${PART_SUFFIX}`;
  for (const other of partials) {
    if (other !== name) await fs.rm(path.join(folder, other), { force: true });
  }
  const target = path.join(folder, name);
  let received = (await sizeOfFile(target)) ?? 0;
  if (part.offset > received) {
    throw refused(part.take, received, `the take has ${received} bytes, not ${part.offset}`);
  }
  if (part.offset === received && received < part.size) {
    const end = part.offset + part.data.length;
    if (end > part.size || (end === part.size) !== part.last) {
      throw refused(part.take, received, `a part ending at ${end} of ${part.size} bytes is wrong`);
    }
    await fs.mkdir(folder, { recursive: true });
    await fs.appendFile(target, part.data);
    received = end;
  }
  if (received < part.size) return { received };
  if (!(await isMp4(target))) {
    await fs.rm(target, { force: true });
    throw refused(part.take, 0, "the take's sound is not MP4");
  }
  const take: TranscriptTake = {
    file: receivedTakeFile(recording.id, part.take),
    offsetMs: part.offsetMs,
    seconds: part.seconds,
    pass: "none",
  };
  await fs.rename(target, path.join(dir, take.file));
  const takes = [...recording.takes, take];
  const { audioRemoved: _removed, ...rest } = recording;
  const next = takes.length >= part.takes ? { ...rest, takes } : { ...recording, takes };
  await save({
    ...file,
    recordings: file.recordings.map((r) => (r.id === recording.id ? next : r)),
  });
  return { received, recording: next };
}

function withAudioOf(
  recording: TranscriptRecording,
  source: TranscriptRecording,
): TranscriptRecording {
  const { audioRemoved: _removed, ...rest } = recording;
  return { ...rest, takes: source.takes, ...(source.audioRemoved ? { audioRemoved: true } : {}) };
}

export function withStoredAudio(
  current: TranscriptRecording | undefined,
  before: TranscriptRecording | undefined,
  after: TranscriptRecording | undefined,
): TranscriptRecording | undefined {
  if (!current || !before || !after) return undefined;
  if (!sameRecording(withAudioOf(before, after), before)) return undefined;
  if (!sameRecording(withAudioOf(current, before), before)) return undefined;
  return withAudioOf(after, current);
}

export async function dropStaleAudioParts(root: string, now = Date.now()): Promise<number> {
  let dropped = 0;
  for (const location of await readdirSafe(root)) {
    for (const id of await readdirSafe(path.join(root, location))) {
      if (!NOTE_ID_RE.test(id)) continue;
      const folder = path.join(root, location, id, NOTE_DIRS.recordings);
      for (const name of await readdirSafe(folder)) {
        if (!name.endsWith(PART_SUFFIX)) continue;
        const stat = await fs.stat(path.join(folder, name)).catch(() => null);
        if (!stat?.isFile() || now - stat.mtimeMs < AUDIO_PART_KEEP_MS) continue;
        await fs.rm(path.join(folder, name), { force: true });
        dropped++;
      }
    }
  }
  return dropped;
}
