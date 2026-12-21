import {
  MAX_BYTES_CHUNK,
  MAX_RECORDING_LINES,
  type RecordingLine,
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../packages/remote-protocol/src";
import { numberSpeakers, type TranscriptRecording } from "../../../shared/notes/transcript";
import { BASE64 } from "./file-writes-support";
import { RpcFailure } from "./room";

export const NOTE_KEYS_KEPT = 200;
export const RECORDING_PART_WAIT_MS = 10 * 60_000;
export const RECORDINGS_HELD = 4;

export interface ReceivedTakeAudio {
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

export interface NoteWrites {
  create(workspaceId: string, title: string): Promise<{ id: string; title: string }>;
  addRecording(workspaceId: string, noteId: string, recording: TranscriptRecording): Promise<void>;
  hasRecording(workspaceId: string, noteId: string, recordingId: string): Promise<boolean>;
  addTakeAudio(workspaceId: string, noteId: string, part: ReceivedTakeAudio): Promise<number>;
  remove(workspaceId: string, noteId: string): Promise<void>;
}

interface Held {
  readonly head: RpcParams<"notes.recording.add">["recording"];
  readonly lines: RecordingLine[];
  next: number;
  at: number;
}

function failure(error: unknown): never {
  if (error instanceof RpcFailure) throw error;
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "not-found" || /^no workspace /.test(message)) {
    throw new RpcFailure(RpcErrorCode.NotFound, message);
  }
  if (code === "bad-request") {
    const data = (error as { data?: unknown }).data;
    throw new RpcFailure(RpcErrorCode.InvalidParams, message, data);
  }
  throw new RpcFailure(RpcErrorCode.Unavailable, message);
}

export async function addTakeAudio(
  notes: NoteWrites,
  { workspaceId, noteId, recordingId, data, ...part }: RpcParams<"notes.recording.audio">,
): Promise<RpcResult<"notes.recording.audio">> {
  const bytes = Buffer.from(data, "base64");
  if (
    !BASE64.test(data) ||
    bytes.length === 0 ||
    bytes.length > MAX_BYTES_CHUNK ||
    bytes.toString("base64") !== data
  ) {
    throw new RpcFailure(RpcErrorCode.InvalidParams, "the part is not base64 of a valid length");
  }
  const received = await notes
    .addTakeAudio(workspaceId, noteId, {
      recordingId,
      takes: part.takes,
      take: part.take,
      offsetMs: part.offsetMs,
      seconds: part.seconds,
      size: part.size,
      offset: part.offset,
      data: bytes,
      last: part.last,
    })
    .catch(failure);
  return { received };
}

export async function deleteNote(
  notes: NoteWrites,
  { workspaceId, noteId }: RpcParams<"notes.delete">,
): Promise<RpcResult<"notes.delete">> {
  await notes.remove(workspaceId, noteId).catch(failure);
  return {};
}

export function receivedRecording(
  head: Held["head"],
  lines: readonly RecordingLine[],
  recordedOn: string | undefined,
  now: number,
): TranscriptRecording {
  const ordered = [...lines].sort((a, b) => a.startMs - b.startMs);
  const spoken = ordered.reduce((ms, line) => Math.max(ms, line.endMs), 0);
  return numberSpeakers({
    id: head.id,
    startedAt: head.startedAt ?? now - Math.max(spoken, head.durationMs ?? 0),
    language: head.language ?? "",
    takes: [],
    speakers: {},
    lines: ordered,
    audioRemoved: true,
    ...(head.durationMs ? { durationMs: head.durationMs } : {}),
    ...(head.skipSummary ? { skipSummary: true } : {}),
    ...(recordedOn ? { recordedOn: recordedOn.slice(0, 80) } : {}),
  });
}

export class NoteIntake {
  private readonly made = new Map<string, Promise<{ id: string; title: string }>>();
  private readonly held = new Map<string, Held>();

  constructor(private readonly now: () => number = Date.now) {}

  async create(
    notes: NoteWrites,
    from: string,
    { workspaceId, title, key }: RpcParams<"notes.create">,
  ): Promise<RpcResult<"notes.create">> {
    const name = `${from}\n${workspaceId}\n${key}`;
    const known = this.made.get(name);
    if (known) return known;
    const making = notes
      .create(workspaceId, title?.trim() ?? "")
      .then(({ id, title }) => ({ id, title }));
    this.made.set(name, making);
    for (const oldest of this.made.keys()) {
      if (this.made.size <= NOTE_KEYS_KEPT) break;
      this.made.delete(oldest);
    }
    return making.catch((error) => {
      this.made.delete(name);
      return failure(error);
    });
  }

  async addRecording(
    notes: NoteWrites,
    from: string,
    recordedOn: string | undefined,
    { workspaceId, noteId, recording, seq, last, lines }: RpcParams<"notes.recording.add">,
  ): Promise<RpcResult<"notes.recording.add">> {
    const done = { noteId, recordingId: recording.id };
    const name = `${from}\n${workspaceId}\n${noteId}\n${recording.id}`;
    const now = this.now();
    for (const [other, held] of this.held) {
      if (now - held.at > RECORDING_PART_WAIT_MS) this.held.delete(other);
    }
    if (await notes.hasRecording(workspaceId, noteId, recording.id).catch(failure)) {
      this.held.delete(name);
      return done;
    }
    let held = this.held.get(name);
    if (seq === 0) {
      held = { head: recording, lines: [], next: 0, at: now };
      this.held.delete(name);
      this.held.set(name, held);
      for (const oldest of this.held.keys()) {
        if (this.held.size <= RECORDINGS_HELD) break;
        this.held.delete(oldest);
      }
    }
    if (!held || held.next !== seq) {
      this.held.delete(name);
      throw new RpcFailure(
        RpcErrorCode.InvalidParams,
        `part ${seq} of the recording is out of order: send it again from part 0`,
      );
    }
    if (held.lines.length + lines.length > MAX_RECORDING_LINES) {
      this.held.delete(name);
      throw new RpcFailure(
        RpcErrorCode.InvalidParams,
        `a recording takes at most ${MAX_RECORDING_LINES} lines`,
      );
    }
    held.lines.push(...lines);
    held.next = seq + 1;
    held.at = now;
    if (!last) return done;
    this.held.delete(name);
    if (held.lines.length === 0) {
      throw new RpcFailure(RpcErrorCode.InvalidParams, "the recording has no lines");
    }
    await notes
      .addRecording(workspaceId, noteId, receivedRecording(held.head, held.lines, recordedOn, now))
      .catch(failure);
    return done;
  }
}
