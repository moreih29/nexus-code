import {
  MAX_EXCLUDED_VOICE_TERMS,
  MAX_VOICE_TERM_CHARS,
  MAX_VOICE_TERMS,
  type VoiceTermList,
} from "../../../shared/remote/voice";

export function splitTerms(input: string): string[] {
  return input
    .split(/[,，、\r\n]+/)
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
}

export type AddTerms =
  | { status: "ok"; terms: string[] }
  | { status: "none" }
  | { status: "too-long" }
  | { status: "too-many" };

export function addTerms(list: readonly string[], input: string): AddTerms {
  const typed = splitTerms(input);
  if (typed.some((term) => term.length > MAX_VOICE_TERM_CHARS)) return { status: "too-long" };
  const seen = new Set(list.map((term) => term.toLowerCase()));
  const added: string[] = [];
  for (const term of typed) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(term);
  }
  if (added.length === 0) return { status: "none" };
  if (list.length + added.length > MAX_VOICE_TERMS) return { status: "too-many" };
  return { status: "ok", terms: [...list, ...added] };
}

export function removeTerm(list: readonly string[], term: string): string[] {
  return list.filter((t) => t !== term);
}

export function pastedTerms(text: string): string {
  return text
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(", ");
}

const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

function exclude(excluded: readonly string[], terms: readonly string[]): string[] {
  const kept = excluded.filter((e) => !terms.some((t) => same(t, e)));
  return [...kept, ...terms].slice(-MAX_EXCLUDED_VOICE_TERMS);
}

export function isAutoTerm(list: VoiceTermList, term: string): boolean {
  return list.auto.some((a) => same(a.term, term));
}

export function withoutTerm(list: VoiceTermList, term: string): VoiceTermList {
  const auto = isAutoTerm(list, term);
  return {
    terms: list.terms.filter((t) => t !== term),
    auto: list.auto.filter((a) => !same(a.term, term)),
    excluded: auto ? exclude(list.excluded, [term]) : list.excluded,
  };
}

export function pinnedTerm(list: VoiceTermList, term: string): VoiceTermList {
  return { ...list, auto: list.auto.filter((a) => !same(a.term, term)) };
}

export function restoredTerm(list: VoiceTermList, term: string): VoiceTermList {
  return { ...list, excluded: list.excluded.filter((e) => e !== term) };
}

export function withoutAutoTerms(list: VoiceTermList): VoiceTermList {
  const autos = list.auto.map((a) => a.term);
  return {
    terms: list.terms.filter((t) => !autos.some((a) => same(a, t))),
    auto: [],
    excluded: exclude(list.excluded, autos),
  };
}
