import { numberSpeakers, type TranscriptLine, type TranscriptRecording } from "./transcript";
import { joinText } from "./transcript-markdown";
import { nextVoiceKey, voicePerson } from "./voices";

export type SpeakerMoveScope = "line" | "following" | "all";

export function movedLines(
  recording: TranscriptRecording,
  shown: Pick<TranscriptLine, "speaker" | "startMs" | "endMs">,
  to: string,
  scope: SpeakerMoveScope = "line",
): TranscriptRecording {
  const from = voicePerson(recording.speakers, shown.speaker);
  if (from === voicePerson(recording.speakers, to)) return recording;
  const first = recording.lines.findIndex(
    (l) => l.startMs === shown.startMs && l.speaker === shown.speaker,
  );
  if (first < 0) return recording;
  let until = first + 1;
  if (scope === "line") {
    while (until < recording.lines.length) {
      const line = recording.lines[until] as TranscriptLine;
      if (line.speaker !== shown.speaker || line.startMs > shown.endMs || line.endMs > shown.endMs)
        break;
      until++;
    }
  }
  const lines = recording.lines.map((l, i) => {
    const selected =
      scope === "line"
        ? i >= first && i < until
        : voicePerson(recording.speakers, l.speaker) === from && (scope === "all" || i >= first);
    if (!selected) return l;
    return { ...l, speaker: to, pinned: true };
  });
  let speakers = recording.speakers;
  let rejected = recording.rejectedVoiceNames;
  if (scope === "all") {
    speakers = { ...recording.speakers };
    for (const key of Object.keys(speakers)) {
      if (voicePerson(recording.speakers, key) === from) delete speakers[key];
    }
    const sourceName = recording.speakers[shown.speaker]?.trim();
    if (sourceName && !speakers[to]?.trim()) speakers[to] = sourceName;
    if (rejected) {
      rejected = { ...rejected };
      const toNames = new Set(Object.hasOwn(rejected, to) ? rejected[to] : []);
      for (const [key, names] of Object.entries(rejected)) {
        if (voicePerson(recording.speakers, key) !== from) continue;
        for (const name of names) toNames.add(name);
        delete rejected[key];
      }
      if (toNames.size) rejected = { ...rejected, [to]: [...toNames] };
    }
  }
  const next = {
    ...recording,
    lines,
    speakers,
    ...(rejected ? { rejectedVoiceNames: rejected } : {}),
  };
  return recording.speakerNumbers ? numberSpeakers(next) : next;
}

export function withRejectedVoiceName(
  recording: TranscriptRecording,
  key: string,
  name: string,
): TranscriptRecording {
  const rejected = Object.hasOwn(recording.rejectedVoiceNames ?? {}, key)
    ? (recording.rejectedVoiceNames?.[key] ?? [])
    : [];
  if (rejected.includes(name)) return recording;
  return {
    ...recording,
    rejectedVoiceNames: { ...recording.rejectedVoiceNames, [key]: [...rejected, name] },
  };
}

export function newSpeakerKey(recording: Pick<TranscriptRecording, "lines" | "speakers">): string {
  return nextVoiceKey([
    ...recording.lines.map((l) => l.speaker),
    ...Object.keys(recording.speakers),
  ]);
}

export function clockOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function speakerName(
  recording: Pick<TranscriptRecording, "speakers" | "speakerNumbers">,
  key: string,
  unnamed: (label: string) => string = (label) => `Speaker ${label}`,
): string {
  return recording.speakers[key]?.trim() || unnamed(recording.speakerNumbers?.[key] ?? key);
}

export function transcriptLinesForCli(recording: TranscriptRecording) {
  const occurrences = new Map<string, number>();
  return recording.lines.map(({ speaker, startMs, endMs, text }) => {
    const times = `${startMs}:${endMs}`;
    const occurrence = (occurrences.get(times) ?? 0) + 1;
    occurrences.set(times, occurrence);
    return {
      id: `${times}:${occurrence}`,
      startMs,
      endMs,
      speaker,
      speakerLabel: `Speaker ${recording.speakerNumbers?.[speaker] ?? speaker}`,
      speakerName: recording.speakers[speaker]?.trim() || null,
      text,
    };
  });
}

export function joinedLines<T extends TranscriptLine>(lines: readonly T[], gapMs = 4000): T[] {
  const out: T[] = [];
  for (const line of lines) {
    const last = out[out.length - 1];
    if (last && last.speaker === line.speaker && line.startMs - last.endMs <= gapMs) {
      out[out.length - 1] = {
        ...last,
        endMs: Math.max(last.endMs, line.endMs),
        text: joinText(last.text, line.text),
      };
    } else out.push({ ...line });
  }
  return out;
}
