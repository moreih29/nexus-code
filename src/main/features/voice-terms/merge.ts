import {
  type AutoVoiceTerm,
  MAX_AUTO_VOICE_TERMS,
  MAX_VOICE_TERMS,
  type SetVoiceTermsArgs,
  type VoiceTermList,
} from "../../../shared/remote/voice";

export const AUTO_TERM_DAYS = 30;
export const MIN_HITS = 2;
const DAY_MS = 86_400_000;

export interface Candidate {
  term: string;
  hits: number;
  firstSeen: number;
  lastSeen: number;
}

export interface Found {
  term: string;
  at: number;
}

const fold = (term: string) => term.trim().toLocaleLowerCase();

export function mergeCandidates(
  candidates: readonly Candidate[],
  found: readonly Found[],
  now: number,
): Candidate[] {
  const byTerm = new Map(candidates.map((c) => [fold(c.term), { ...c }]));
  for (const { term, at } of found) {
    const key = fold(term);
    const was = byTerm.get(key);
    if (was) {
      was.hits += 1;
      was.lastSeen = Math.max(was.lastSeen, at);
    } else {
      byTerm.set(key, { term, hits: 1, firstSeen: at, lastSeen: at });
    }
  }
  const oldest = now - AUTO_TERM_DAYS * DAY_MS;
  return [...byTerm.values()].filter((c) => c.lastSeen >= oldest);
}

export function expiresAt(term: AutoVoiceTerm): number {
  return term.lastSeenAt + AUTO_TERM_DAYS * DAY_MS;
}

export function nextVoiceTerms(
  list: VoiceTermList,
  candidates: readonly Candidate[],
  usedAt: (term: string) => number | undefined,
  now: number,
): (SetVoiceTermsArgs & { added: string[] }) | null {
  const excluded = new Set(list.excluded.map(fold));
  const present = new Set(list.terms.map(fold));
  const found = new Map(candidates.map((c) => [fold(c.term), c]));
  const oldest = now - AUTO_TERM_DAYS * DAY_MS;
  const gone = new Set<string>();
  const auto: AutoVoiceTerm[] = [];
  for (const term of list.auto) {
    if (!present.has(fold(term.term))) continue;
    const candidate = found.get(fold(term.term));
    const lastSeenAt = Math.max(term.lastSeenAt, usedAt(term.term) ?? 0, candidate?.lastSeen ?? 0);
    if (lastSeenAt < oldest) {
      gone.add(fold(term.term));
      continue;
    }
    auto.push({ ...term, lastSeenAt, hits: Math.max(term.hits, candidate?.hits ?? 0) });
  }
  const terms = list.terms.filter((term) => !gone.has(fold(term)));
  const taken = new Set(terms.map(fold));
  const added: string[] = [];
  const fresh = candidates
    .filter((c) => c.hits >= MIN_HITS && !excluded.has(fold(c.term)) && !taken.has(fold(c.term)))
    .sort((a, b) => b.hits - a.hits || b.lastSeen - a.lastSeen);
  for (const c of fresh) {
    if (auto.length >= MAX_AUTO_VOICE_TERMS || terms.length >= MAX_VOICE_TERMS) break;
    terms.push(c.term);
    taken.add(fold(c.term));
    auto.push({ term: c.term, addedAt: now, lastSeenAt: Math.max(c.lastSeen, now), hits: c.hits });
    added.push(c.term);
  }
  const next = { terms, auto, excluded: list.excluded };
  const same = JSON.stringify([list.terms, list.auto]) === JSON.stringify([next.terms, next.auto]);
  return same ? null : { ...next, added };
}
