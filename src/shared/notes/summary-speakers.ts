import { speakersOf, type TranscriptRecording } from "./transcript";

export type SummaryLanguage = "ko" | "en";

export interface SummarySpeaker {
  voice: string;
  key: string;
  name: string;
}

type SpeakerSource = Pick<TranscriptRecording, "lines" | "speakers">;

export function summarySpeakers(
  recording: SpeakerSource,
  language: SummaryLanguage,
): SummarySpeaker[] {
  return speakersOf(recording).map((voice, index) => ({
    voice,
    key: `S${index + 1}`,
    name:
      recording.speakers[voice]?.trim() || `${language === "ko" ? "화자" : "Speaker"} ${index + 1}`,
  }));
}

export interface SpeakerRename {
  voice: string;
  from: string;
  to: string;
}

export function speakerRenames(
  before: SpeakerSource,
  after: SpeakerSource,
  language: SummaryLanguage,
): SpeakerRename[] {
  const was = new Map(summarySpeakers(before, language).map((s) => [s.voice, s.name]));
  const now = new Map(summarySpeakers(after, language).map((s) => [s.voice, s.name]));
  const renames: SpeakerRename[] = [];
  for (const [voice, from] of was) {
    const to = now.get(voice);
    if (to === undefined || to === from) continue;
    if ((before.speakers[voice]?.trim() ?? "") === (after.speakers[voice]?.trim() ?? "")) continue;
    renames.push({ voice, from, to });
  }
  return renames;
}

function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function namePattern(name: string): string {
  const tail = /[A-Za-z]$/.test(name) ? "(?![A-Za-z])" : /\d$/.test(name) ? "(?!\\d)" : "";
  return `(?<![\\p{L}\\p{N}])${literal(name)}${tail}`;
}

export function renameSpeakersIn(text: string, renames: readonly SpeakerRename[]): string {
  const byName = new Map<string, string>();
  for (const { from, to } of renames) if (from && !byName.has(from)) byName.set(from, to);
  if (!byName.size) return text;
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(names.map((name) => `(${namePattern(name)})`).join("|"), "gu");
  return text.replace(pattern, (match) => byName.get(match) ?? match);
}
