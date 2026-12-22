import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  EMPTY_TRANSCRIPT,
  numberSpeakers,
  peopleIn,
  recordingMs,
  type TranscriptFile,
  TranscriptFileSchema,
  type TranscriptRecording,
} from "../../../shared/notes/transcript";
import type { NoteRecordingSummary } from "../../../shared/notes/types";
import { exists, stamp } from "./store-support";

export function sameRecording(
  current?: TranscriptRecording,
  expected?: TranscriptRecording,
): boolean {
  if (current && !current.speakerNumbers && expected?.speakerNumbers)
    return isDeepStrictEqual(numberSpeakers(current), expected);
  return isDeepStrictEqual(current, expected);
}

export const TRANSCRIPT_JSON = "transcript.json";
export const TRANSCRIPT_MD = "transcript.md";

const TRANSCRIPT_UNREADABLE = "transcript.unreadable";

async function storedTranscript(dir: string): Promise<TranscriptFile | "missing" | "unreadable"> {
  let text: string;
  try {
    text = await fs.readFile(path.join(dir, TRANSCRIPT_JSON), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
  try {
    return TranscriptFileSchema.parse(JSON.parse(text));
  } catch {
    return "unreadable";
  }
}

export async function readTranscript(dir: string): Promise<TranscriptFile> {
  const stored = await storedTranscript(dir);
  return typeof stored === "string" ? EMPTY_TRANSCRIPT : stored;
}

export async function keepUnreadableTranscript(dir: string): Promise<void> {
  if ((await storedTranscript(dir)) !== "unreadable") return;
  const kept = `${TRANSCRIPT_UNREADABLE}-${stamp()}-${randomBytes(3).toString("hex")}`;
  await fs.copyFile(path.join(dir, TRANSCRIPT_JSON), path.join(dir, `${kept}.json`));
  const markdown = path.join(dir, TRANSCRIPT_MD);
  if (await exists(markdown)) await fs.copyFile(markdown, path.join(dir, `${kept}.md`));
}

export async function recordingSummary(dir: string): Promise<NoteRecordingSummary | undefined> {
  const file = await readTranscript(dir).catch(() => EMPTY_TRANSCRIPT);
  if (!file.recordings.length) return undefined;
  return {
    recordings: file.recordings.length,
    ms: file.recordings.reduce((ms, r) => ms + recordingMs(r), 0),
    people: file.recordings.reduce((most, r) => Math.max(most, peopleIn(r)), 0),
  };
}
