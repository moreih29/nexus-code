export interface HeardPart {
  readonly id: number;
  readonly label?: string;
  readonly speaker: string;
  readonly text: string;
  readonly startMs: number;
}

interface WaitingPart extends HeardPart {
  readonly since: number;
}

export interface Heard {
  readonly waiting: readonly WaitingPart[];
  readonly live: HeardPart | null;
  readonly next: number;
}

export const NOTHING_HEARD: Heard = { waiting: [], live: null, next: 0 };
export const WAITING_MS = 8000;

const SENTENCE_END = /[.?!…。？！]\s*$/u;

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

export function continues(before: string, after: string): boolean {
  const a = words(before);
  const b = words(after);
  if (!a.length || !b.length) return false;
  if (a.join("").startsWith(b.join("")) || b.join("").startsWith(a.join(""))) return true;
  const known = new Set(b);
  return a.filter((word) => known.has(word)).length * 2 >= Math.min(a.length, b.length);
}

const isShown = (part: WaitingPart) => SENTENCE_END.test(part.text);

export function withoutStale(heard: Heard, now: number): Heard {
  const waiting = heard.waiting.filter((part) => now - part.since < WAITING_MS);
  return waiting.length === heard.waiting.length ? heard : { ...heard, waiting };
}

export function hear(heard: Heard, said: Omit<HeardPart, "id">, now: number): Heard {
  const { waiting, live, next } = withoutStale(heard, now);
  if (!said.text) return { waiting, live: null, next };
  if (live && continues(live.text, said.text))
    return { waiting, live: { ...said, id: live.id, startMs: live.startMs }, next };
  return {
    waiting: live ? [...waiting, { ...live, since: now }] : waiting,
    live: { ...said, id: next },
    next: next + 1,
  };
}

export function settle(heard: Heard, text: string): Heard {
  if (!words(text).length) return { ...heard, live: null };
  const at = heard.waiting.findIndex((part) => continues(part.text, text));
  if (at >= 0) return { ...heard, waiting: heard.waiting.slice(at + 1) };
  if (heard.live && continues(heard.live.text, text)) return { ...heard, waiting: [], live: null };
  const oldest = heard.waiting.findIndex(isShown);
  if (oldest >= 0) return { ...heard, waiting: heard.waiting.slice(oldest + 1) };
  return { ...heard, live: null };
}

export function partsOf(heard: Heard): HeardPart[] {
  return [...heard.waiting.filter(isShown), ...(heard.live ? [heard.live] : [])];
}

export function everyPart(heard: Heard): HeardPart[] {
  return [...heard.waiting, ...(heard.live ? [heard.live] : [])];
}

export function renameSpeakers(heard: Heard, from: ReadonlySet<string>, to: string): Heard {
  const renamed = <T extends HeardPart>(part: T): T =>
    from.has(part.speaker) ? { ...part, speaker: to } : part;
  return {
    ...heard,
    waiting: heard.waiting.map(renamed),
    live: heard.live && renamed(heard.live),
  };
}
