import { z } from "zod";
import {
  NonnegativeNumberSchema,
  NumberSchema,
  PositiveIntegerSchema,
} from "../../../packages/remote-protocol/src/validation";
import { nextVoiceKey, voicePerson } from "./voices";

export const TRANSCRIPT_VERSION = 1;

export const RECORDING_ID_RE = /^r[0-9a-z]{6,12}[0-9a-f]{4}$/;

export const TAKE_FILE_RE = /^recordings\/r[0-9a-z]{6,12}[0-9a-f]{4}-\d{1,3}\.(webm|ogg|m4a)$/;

export const ParticipantCountSchema = z.union([
  z.literal("auto"),
  z.literal("7+"),
  PositiveIntegerSchema,
]);
export type ParticipantCount = z.infer<typeof ParticipantCountSchema>;

export const PARTICIPANT_OPTIONS = ["auto", 2, 3, 4, 5, 6, "7+"] as const;

export const TranscriptLineSchema = z.object({
  speaker: z.string().min(1).max(40),
  startMs: NonnegativeNumberSchema,
  endMs: NonnegativeNumberSchema,
  text: z.string(),
  pinned: z.boolean().optional(),
});
export type TranscriptLine = z.infer<typeof TranscriptLineSchema>;

export const TakePassSchema = z.enum(["none", "pending", "done", "error"]);
export type TakePass = z.infer<typeof TakePassSchema>;

export const TranscriptTakeSchema = z.object({
  file: z.string().regex(TAKE_FILE_RE),
  offsetMs: NonnegativeNumberSchema,
  seconds: NonnegativeNumberSchema,
  token: z.string().optional(),
  transcriptionId: z.string().optional(),
  pass: TakePassSchema,
});
export type TranscriptTake = z.infer<typeof TranscriptTakeSchema>;

export const TranscriptRecordingSchema = z.object({
  id: z.string().regex(RECORDING_ID_RE),
  startedAt: NumberSchema,
  language: z.string(),
  takes: z.array(TranscriptTakeSchema),
  speakers: z.record(z.string(), z.string()),
  lines: z.array(TranscriptLineSchema),
  rejectedVoiceNames: z.record(z.string(), z.array(z.string().min(1).max(80))).optional(),
  highlights: z.array(NonnegativeNumberSchema).optional(),
  includeMemo: z.boolean().optional(),
  skipSummary: z.boolean().optional(),
  audioRemoved: z.boolean().optional(),
  recordedOn: z.string().max(80).optional(),
  durationMs: NonnegativeNumberSchema.optional(),
  voicePrint: z.boolean().optional(),
  participantCount: ParticipantCountSchema.optional(),
  speakerPromptDismissed: z.boolean().optional(),
  speakerNumbers: z.record(z.string(), z.string()).optional(),
});
export type TranscriptRecording = z.infer<typeof TranscriptRecordingSchema>;

export const TranscriptEditSchema = z.object({
  id: z.string().regex(RECORDING_ID_RE),
  before: TranscriptRecordingSchema.optional(),
  after: TranscriptRecordingSchema.optional(),
});
export type TranscriptEdit = z.infer<typeof TranscriptEditSchema>;

export const TranscriptFileSchema = z.object({
  version: z.literal(TRANSCRIPT_VERSION),
  recordings: z.array(TranscriptRecordingSchema),
});
export type TranscriptFile = z.infer<typeof TranscriptFileSchema>;

export const EMPTY_TRANSCRIPT: TranscriptFile = { version: TRANSCRIPT_VERSION, recordings: [] };

export function speakerKey(take: number, label: string): string {
  return take === 0 ? label : `${take + 1}.${label}`;
}

export function takeFile(recordingId: string, take: number): string {
  return `recordings/${recordingId}-${take + 1}.webm`;
}

export function speakersOf(recording: Pick<TranscriptRecording, "lines">): string[] {
  return [...new Set(recording.lines.map((line) => line.speaker))];
}

export function numberSpeakers(recording: TranscriptRecording): TranscriptRecording {
  const numbers = new Map<string, string>();
  const speakerNumbers = Object.fromEntries(
    speakersOf({ lines: [...recording.lines].sort((a, b) => a.startMs - b.startMs) }).map((key) => {
      const person = voicePerson(recording.speakers, key);
      const number = numbers.get(person) ?? String(numbers.size + 1);
      numbers.set(person, number);
      return [key, number];
    }),
  );
  return { ...recording, speakerNumbers };
}

export function peopleIn(recording: Pick<TranscriptRecording, "lines" | "speakers">): number {
  return new Set(speakersOf(recording).map((key) => voicePerson(recording.speakers, key))).size;
}

export function protectedVoiceCount(recording: TranscriptRecording): number {
  const protectedPeople = new Set<string>();
  for (const line of recording.lines) {
    if (line.pinned || recording.speakers[line.speaker]?.trim()) {
      protectedPeople.add(voicePerson(recording.speakers, line.speaker));
    }
  }
  return protectedPeople.size;
}

export function shouldPromptSpeakerCount(recording: TranscriptRecording): boolean {
  if (recording.speakerPromptDismissed || recording.audioRemoved) return false;
  if (typeof recording.participantCount === "number") return false;
  const activity = new Map<string, number>();
  let total = 0;
  for (const line of recording.lines) {
    const person = voicePerson(recording.speakers, line.speaker);
    const ms = Math.max(0, line.endMs - line.startMs);
    activity.set(person, (activity.get(person) ?? 0) + ms);
    total += ms;
  }
  if (recording.participantCount === "7+") return activity.size >= 9;
  if (activity.size > 4) return true;
  const durations = [...activity.values()];
  return (
    activity.size >= 3 &&
    (durations.some((ms) => ms <= 1500) || durations.filter((ms) => ms < total * 0.05).length >= 2)
  );
}

export function asksSpeakerCount(recording: TranscriptRecording, voicePrint: boolean): boolean {
  return (
    voicePrint &&
    recording.takes.length > 0 &&
    recording.lines.length > 0 &&
    shouldPromptSpeakerCount(recording)
  );
}

export function recordingMs(
  recording: Pick<TranscriptRecording, "takes" | "lines" | "durationMs">,
): number {
  const takes = recording.takes.reduce((ms, t) => Math.max(ms, t.offsetMs + t.seconds * 1000), 0);
  const words = recording.lines.reduce((ms, l) => Math.max(ms, l.endMs), 0);
  return Math.max(takes, words, recording.durationMs ?? 0);
}

export function carryNames(
  live: readonly TranscriptLine[],
  names: Readonly<Record<string, string>>,
  next: readonly TranscriptLine[],
): Record<string, string> {
  const overlap = new Map<string, Map<string, number>>();
  for (const n of next) {
    for (const l of live) {
      const shared = Math.min(n.endMs, l.endMs) - Math.max(n.startMs, l.startMs);
      if (shared <= 0) continue;
      const person = voicePerson(names, l.speaker);
      const byPerson = overlap.get(n.speaker) ?? new Map<string, number>();
      byPerson.set(person, (byPerson.get(person) ?? 0) + shared);
      overlap.set(n.speaker, byPerson);
    }
  }
  const heir = new Map<string, { speaker: string; ms: number }>();
  const personOfNew = new Map<string, string>();
  for (const [speaker, byPerson] of overlap) {
    let best = "";
    let most = 0;
    for (const [person, ms] of byPerson) {
      if (ms > most) {
        most = ms;
        best = person;
      }
    }
    personOfNew.set(speaker, best);
    const held = heir.get(best);
    if (!held || most > held.ms) heir.set(best, { speaker, ms: most });
  }
  const out: Record<string, string> = {};
  for (const [speaker, person] of personOfNew) {
    if (person.startsWith("name:") && heir.get(person)?.speaker === speaker) {
      out[speaker] = person.slice("name:".length);
    }
  }
  return out;
}

export function withSecondPass(
  recording: TranscriptRecording,
  take: number,
  segments: readonly TranscriptLine[],
): TranscriptRecording {
  const t = recording.takes[take];
  if (!t) return recording;
  const words = segments.filter((segment) => segment.text.trim());
  if (!words.length) return recording;
  const until = recording.takes[take + 1]?.offsetMs ?? Number.POSITIVE_INFINITY;
  const inTake = (l: TranscriptLine) => l.startMs >= t.offsetMs && l.startMs < until;
  const old = recording.lines.filter(inTake);
  const rest = recording.lines.filter((l) => !inTake(l));
  if (recording.voicePrint) {
    return numberSpeakers(withSecondPassByVoice(recording, t, old, rest, words));
  }

  const pinned = old.filter((l) => l.pinned);
  const retained = new Set([...rest, ...pinned].map((l) => l.speaker));
  const oldKeys = new Set(old.map((l) => l.speaker));
  const taken = new Set([
    ...Object.keys(recording.speakers),
    ...recording.lines.map((l) => l.speaker),
  ]);
  for (const s of words) taken.add(speakerKey(take, s.speaker));
  const byLabel = new Map<string, string>();
  const keyOfLabel = (label: string) => {
    const original = speakerKey(take, label);
    if (!retained.has(original)) return original;
    const existing = byLabel.get(label);
    if (existing !== undefined) return existing;
    const key = nextVoiceKey(taken);
    taken.add(key);
    byLabel.set(label, key);
    return key;
  };
  const fresh = words.map((s): TranscriptLine => {
    const startMs = t.offsetMs + s.startMs;
    const endMs = t.offsetMs + s.endMs;
    const manual = pinnedSpeaker(overlapBySpeaker(pinned, startMs, endMs), endMs - startMs);
    return {
      speaker: manual ?? keyOfLabel(s.speaker),
      startMs,
      endMs,
      text: s.text.trim(),
      ...(manual ? { pinned: true } : {}),
    };
  });
  const carried = carryNames(
    old,
    recording.speakers,
    fresh.filter((l) => !l.pinned),
  );
  const speakers: Record<string, string> = {};
  const keyInTake = (key: string) =>
    take === 0 ? !key.includes(".") : key.startsWith(`${take + 1}.`);
  for (const [key, name] of Object.entries(recording.speakers)) {
    if (retained.has(key) || (!oldKeys.has(key) && !keyInTake(key))) speakers[key] = name;
  }
  Object.assign(speakers, carried);
  return numberSpeakers({
    ...recording,
    speakers,
    lines: [...rest, ...fresh].sort((a, b) => a.startMs - b.startMs),
  });
}

function withSecondPassByVoice(
  recording: TranscriptRecording,
  take: TranscriptTake,
  old: readonly TranscriptLine[],
  rest: readonly TranscriptLine[],
  segments: readonly TranscriptLine[],
): TranscriptRecording {
  const taken = new Set([
    ...recording.lines.map((l) => l.speaker),
    ...Object.keys(recording.speakers),
  ]);
  const limit =
    typeof recording.participantCount === "number" ? recording.participantCount : undefined;
  const existing = new Map(
    recording.lines.map((l) => [voicePerson(recording.speakers, l.speaker), l.speaker]),
  );
  const byLabel = new Map<string, string>();
  const keyOfLabel = (label: string) => {
    let key = byLabel.get(label);
    if (!key) {
      key =
        limit !== undefined && existing.size >= limit ? existing.values().next().value : undefined;
      key ??= nextVoiceKey(taken);
      taken.add(key);
      existing.set(voicePerson(recording.speakers, key), key);
      byLabel.set(label, key);
    }
    return key;
  };
  const fresh = segments.map((s): TranscriptLine => {
    const startMs = take.offsetMs + s.startMs;
    const endMs = take.offsetMs + s.endMs;
    const shared = new Map<string, number>();
    const pinned = new Map<string, number>();
    let near: TranscriptLine | null = null;
    for (const l of old) {
      const ms = Math.min(endMs, l.endMs) - Math.max(startMs, l.startMs);
      if (ms > 0) {
        shared.set(l.speaker, (shared.get(l.speaker) ?? 0) + ms);
        if (l.pinned) pinned.set(l.speaker, (pinned.get(l.speaker) ?? 0) + ms);
      }
      const gap = Math.abs((l.startMs + l.endMs) / 2 - (startMs + endMs) / 2);
      if (!near || gap < Math.abs((near.startMs + near.endMs) / 2 - (startMs + endMs) / 2))
        near = l;
    }
    const manual = pinnedSpeaker(pinned, endMs - startMs);
    const speaker = manual ?? greatestOverlap(shared) ?? near?.speaker ?? keyOfLabel(s.speaker);
    return {
      speaker,
      startMs,
      endMs,
      text: s.text.trim(),
      ...(manual ? { pinned: true } : {}),
    };
  });
  return { ...recording, lines: [...rest, ...fresh].sort((a, b) => a.startMs - b.startMs) };
}

function overlapBySpeaker(
  lines: readonly TranscriptLine[],
  startMs: number,
  endMs: number,
): Map<string, number> {
  const shared = new Map<string, number>();
  for (const line of lines) {
    const ms = Math.min(endMs, line.endMs) - Math.max(startMs, line.startMs);
    if (ms > 0) shared.set(line.speaker, (shared.get(line.speaker) ?? 0) + ms);
  }
  return shared;
}

function pinnedSpeaker(
  shared: ReadonlyMap<string, number>,
  durationMs: number,
): string | undefined {
  const speaker = greatestOverlap(shared);
  return speaker && (shared.get(speaker) ?? 0) >= durationMs / 4 ? speaker : undefined;
}

function greatestOverlap(shared: ReadonlyMap<string, number>): string | undefined {
  let speaker: string | undefined;
  let most = 0;
  for (const [key, ms] of shared) {
    if (ms <= most) continue;
    most = ms;
    speaker = key;
  }
  return speaker;
}
