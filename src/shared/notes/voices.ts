export const GROUP_MIN_MS = 2500;
export const SAME_VOICE = 0.6;
export const LIVE_MATCH = 0.5;
export const SHORT_MATCH = 0.35;
export const NEW_VOICE_MS = 3000;
export const SMALL_GROUP = 4;
export const SMALL_GROUP_MS = 20_000;
export const SMALL_MATCH = 0.3;
export const COUNTED_GROUP_MIN_MS = 2000;
export const DIFFERENT_VOICES = 0.45;
export const NEIGHBOR_GAP_MS = 2000;
const NEIGHBOR_LOOKBACK = 12;
const COUNTED_LIVE_MATCH = 0.45;
const COUNTED_NEW_VOICE_MS = 2200;
const CENTROID_MATCH = 0.66;

export interface VoiceLine {
  at: number;
  ms: number;
  key: string;
  pinned?: boolean;
}

export interface VoiceSample extends VoiceLine {
  vector: ArrayLike<number>;
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number);
  return s;
}

function addInto(into: Float64Array, v: ArrayLike<number>): void {
  for (let i = 0; i < into.length; i++) into[i] = (into[i] as number) + (v[i] as number);
}

export function nextVoiceKey(taken: Iterable<string>): string {
  const keys = new Set(taken);
  let n = 1;
  while (keys.has(String(n))) n++;
  return String(n);
}

export function voicePerson(names: Readonly<Record<string, string>>, key: string): string {
  const name = names[key]?.trim();
  return name ? `name:${name}` : `voice:${key}`;
}

export function voiceSums(
  samples: readonly VoiceSample[],
  groupMinMs = GROUP_MIN_MS,
): Map<string, { sum: Float64Array; count: number }> {
  const out = new Map<string, { sum: Float64Array; count: number }>();
  for (const s of samples) {
    if (s.ms < groupMinMs && !s.pinned) continue;
    let v = out.get(s.key);
    if (!v) {
      v = { sum: new Float64Array(s.vector.length), count: 0 };
      out.set(s.key, v);
    }
    addInto(v.sum, s.vector);
    v.count += 1;
  }
  return out;
}

export function nearestVoice(
  sums: ReadonlyMap<string, { sum: ArrayLike<number>; count: number }>,
  vector: ArrayLike<number>,
): { key: string; similarity: number } | null {
  let best: { key: string; similarity: number } | null = null;
  for (const [key, { sum, count }] of sums) {
    if (!count) continue;
    const similarity = dot(sum, vector) / count;
    if (!best || similarity > best.similarity) best = { key, similarity };
  }
  return best;
}

export function liveVoice(
  sums: ReadonlyMap<string, { sum: ArrayLike<number>; count: number }>,
  sample: { vector: ArrayLike<number> | null; ms: number },
  taken: Iterable<string>,
  fallback: string | null,
  target?: number,
  names: Readonly<Record<string, string>> = {},
): string {
  const near = sample.vector ? nearestVoice(sums, sample.vector) : null;
  const counted = target !== undefined;
  const keys = new Set(taken);
  if (counted && new Set([...keys].map((key) => voicePerson(names, key))).size >= target) {
    return near?.key ?? fallback ?? keys.values().next().value ?? nextVoiceKey(keys);
  }
  if (near && near.similarity >= (counted ? COUNTED_LIVE_MATCH : LIVE_MATCH)) return near.key;
  if (!near && fallback) return fallback;
  if (sample.vector && sample.ms >= (counted ? COUNTED_NEW_VOICE_MS : NEW_VOICE_MS))
    return nextVoiceKey(keys);
  if (near && near.similarity >= SHORT_MATCH) return near.key;
  return fallback ?? (counted ? near?.key : null) ?? nextVoiceKey(keys);
}

export function turnVoice(before: readonly VoiceLine[], at: number): string | null {
  const previous = before.at(-1);
  if (!previous || at - (previous.at + previous.ms) > NEIGHBOR_GAP_MS) return null;
  for (let i = before.length - 2; i >= Math.max(0, before.length - 1 - NEIGHBOR_LOOKBACK); i--) {
    const key = (before[i] as VoiceLine).key;
    if (key !== previous.key) return key;
  }
  return null;
}

interface Cluster {
  members: number[];
  weight: number;
  pinned: string | null;
  alive: boolean;
}

interface VoiceGroup extends Cluster {
  sum: Float64Array;
}

function apart(a: Cluster, b: Cluster): boolean {
  return a.pinned !== null && b.pinned !== null && a.pinned !== b.pinned;
}

function mergeCentroids(
  groups: readonly VoiceGroup[],
  samples: readonly VoiceSample[],
  minSpeechMs: number,
): void {
  const eligible = groups.filter(
    (g) =>
      g.alive &&
      (minSpeechMs === 0 ||
        g.members.reduce((ms, i) => ms + (samples[i] as VoiceSample).ms, 0) >= minSpeechMs),
  );
  for (;;) {
    let left: VoiceGroup | undefined;
    let right: VoiceGroup | undefined;
    let best = CENTROID_MATCH;
    for (let i = 0; i < eligible.length; i++) {
      const a = eligible[i] as VoiceGroup;
      if (!a.alive) continue;
      const norm = dot(a.sum, a.sum);
      for (let j = i + 1; j < eligible.length; j++) {
        const b = eligible[j] as VoiceGroup;
        if (!b.alive || apart(a, b)) continue;
        const scale = Math.sqrt(norm * dot(b.sum, b.sum));
        const score = dot(a.sum, b.sum) / scale;
        if (score > best) {
          left = a;
          right = b;
          best = score;
        }
      }
    }
    if (!left || !right) return;
    if (right.pinned !== null || (left.pinned === null && left.weight < right.weight))
      [left, right] = [right, left];
    left.members.push(...right.members);
    left.weight += right.weight;
    addInto(left.sum, right.sum);
    right.alive = false;
  }
}

export function regroupVoices(input: {
  samples: readonly VoiceSample[];
  names: Readonly<Record<string, string>>;
  sameVoice?: number;
  lines?: readonly VoiceLine[];
  target?: number;
  followTurns?: boolean;
  minCentroidSpeechMs?: number;
}): Map<number, string> {
  const { samples, names } = input;
  const threshold = input.sameVoice ?? SAME_VOICE;
  const counted = input.target !== undefined;
  const minCentroidSpeechMs = input.followTurns ? 0 : input.minCentroidSpeechMs;
  const consolidate = !counted && minCentroidSpeechMs !== undefined;
  const lines = input.lines ?? samples;
  const protectedKeys = new Map<string, string>();
  for (const line of lines) {
    if (!line.pinned && !names[line.key]?.trim()) continue;
    const person = voicePerson(names, line.key);
    if (!protectedKeys.has(person)) protectedKeys.set(person, line.key);
  }
  const limit = Math.max(input.target ?? 0, protectedKeys.size);
  const protectedPerson = (line: VoiceLine) =>
    line.pinned || names[line.key]?.trim() ? voicePerson(names, line.key) : null;
  const minMs = counted ? COUNTED_GROUP_MIN_MS : GROUP_MIN_MS;
  const useShortAnchors = counted && !samples.some((s) => s.ms >= minMs);
  const units: {
    vectorSum: Float64Array;
    count: number;
    members: number[];
    pinned: string | null;
  }[] = [];
  const byPerson = new Map<string, number>();
  const dims = samples[0]?.vector.length ?? 0;
  const unitOf = (pinned: string | null) => {
    if (pinned !== null) {
      const have = byPerson.get(pinned);
      if (have !== undefined) return units[have] as (typeof units)[number];
    }
    const unit = { vectorSum: new Float64Array(dims), count: 0, members: [] as number[], pinned };
    units.push(unit);
    if (pinned !== null) byPerson.set(pinned, units.length - 1);
    return unit;
  };
  const short: number[] = [];
  samples.forEach((s, i) => {
    const person = protectedPerson(s);
    if (person === null && s.ms < minMs && !useShortAnchors) {
      short.push(i);
      return;
    }
    const unit = unitOf(person);
    addInto(unit.vectorSum, s.vector);
    unit.count += 1;
    unit.members.push(i);
  });
  if (counted) for (const person of protectedKeys.keys()) unitOf(person);

  const n = units.length;
  const clusters: Cluster[] = units.map((u) => ({
    members: u.members,
    weight: u.count,
    pinned: u.pinned,
    alive: true,
  }));
  const sums = units.map((u) => u.vectorSum);
  const sim = new Float64Array(n * n);
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const weight = (clusters[a] as Cluster).weight * (clusters[b] as Cluster).weight;
      const v = weight ? dot(sums[a] as Float64Array, sums[b] as Float64Array) / weight : -1;
      sim[a * n + b] = v;
      sim[b * n + a] = v;
    }
  }
  const best = new Int32Array(n).fill(-1);
  const bestSim = new Float64Array(n).fill(Number.NEGATIVE_INFINITY);
  const findBest = (a: number) => {
    best[a] = -1;
    bestSim[a] = Number.NEGATIVE_INFINITY;
    const ca = clusters[a] as Cluster;
    for (let b = 0; b < n; b++) {
      if (b === a) continue;
      const cb = clusters[b] as Cluster;
      if (!cb.alive || apart(ca, cb)) continue;
      const v = sim[a * n + b] as number;
      if (v > (bestSim[a] as number)) {
        bestSim[a] = v;
        best[a] = b;
      }
    }
  };
  for (let a = 0; a < n; a++) findBest(a);
  for (let remaining = n; ; remaining--) {
    let a = -1;
    for (let i = 0; i < n; i++) {
      if (
        (clusters[i] as Cluster).alive &&
        best[i] !== -1 &&
        (a === -1 || (bestSim[i] as number) > (bestSim[a] as number))
      )
        a = i;
    }
    const over = counted && remaining > limit;
    if (a === -1 || (bestSim[a] as number) < (over ? DIFFERENT_VOICES : threshold)) break;
    const b = best[a] as number;
    const ca = clusters[a] as Cluster;
    const cb = clusters[b] as Cluster;
    for (let c = 0; c < n; c++) {
      if (c === a || c === b || !(clusters[c] as Cluster).alive) continue;
      const weight = ca.weight + cb.weight;
      const v = weight
        ? ((sim[a * n + c] as number) * ca.weight + (sim[b * n + c] as number) * cb.weight) / weight
        : -1;
      sim[a * n + c] = v;
      sim[c * n + a] = v;
    }
    ca.members.push(...cb.members);
    ca.weight += cb.weight;
    ca.pinned ??= cb.pinned;
    addInto(sums[a] as Float64Array, sums[b] as Float64Array);
    cb.alive = false;
    for (let c = 0; c < n; c++) {
      const cc = clusters[c] as Cluster;
      if (!cc.alive) continue;
      if (c === a || best[c] === a || best[c] === b) findBest(c);
      else if (!apart(cc, ca) && (sim[c * n + a] as number) > (bestSim[c] as number)) {
        bestSim[c] = sim[c * n + a] as number;
        best[c] = a;
      }
    }
  }
  const groups = clusters
    .map((c, i) => ({ ...c, sum: sums[i] as Float64Array }))
    .filter((c) => c.alive);
  const absorb = (g: VoiceGroup, floor: number) => {
    let into: VoiceGroup | null = null;
    let most = floor;
    for (const h of groups) {
      if (h === g || !h.alive) continue;
      const v = dot(g.sum, h.sum) / (g.weight * h.weight);
      if (v >= most) {
        most = v;
        into = h;
      }
    }
    if (!into) return false;
    into.members.push(...g.members);
    into.weight += g.weight;
    addInto(into.sum, g.sum);
    g.alive = false;
    return true;
  };
  const byWeight = [...groups].sort((x, y) => x.weight - y.weight);
  if (counted) {
    let alive = groups.length;
    for (const g of byWeight) {
      if (alive <= limit) break;
      if (g.pinned === null && absorb(g, Number.NEGATIVE_INFINITY)) alive--;
    }
  } else {
    for (const g of byWeight) {
      if (!g.alive || g.pinned !== null || g.members.length >= SMALL_GROUP) continue;
      const ms = g.members.reduce((total, m) => total + (samples[m] as VoiceSample).ms, 0);
      if (ms < SMALL_GROUP_MS) absorb(g, SMALL_MATCH);
    }
  }
  if (consolidate) mergeCentroids(groups, samples, minCentroidSpeechMs);
  for (let i = groups.length - 1; i >= 0; i--)
    if (!(groups[i] as (typeof groups)[number]).alive) groups.splice(i, 1);

  const votes: { group: number; key: string; weight: number }[] = [];
  groups.forEach((g, gi) => {
    const byKey = new Map<string, number>();
    for (const m of g.members) {
      const s = samples[m] as VoiceSample;
      if (!s.pinned) byKey.set(s.key, (byKey.get(s.key) ?? 0) + 1);
    }
    for (const [key, weight] of byKey) votes.push({ group: gi, key, weight });
  });
  votes.sort((x, y) => y.weight - x.weight);
  const keyOfGroup = new Map<number, string>();
  const namedKeys = Object.keys(names).filter((key) => names[key]?.trim());
  const used = new Set(namedKeys);
  if (counted) {
    for (const line of lines) if (line.pinned) used.add(line.key);
  }
  groups.forEach((g, gi) => {
    if (g.pinned === null || (!counted && !g.pinned.startsWith("name:"))) return;
    const key = protectedKeys.get(g.pinned);
    if (key !== undefined) keyOfGroup.set(gi, key);
  });
  for (const v of votes) {
    if (keyOfGroup.has(v.group) || used.has(v.key)) continue;
    keyOfGroup.set(v.group, v.key);
    used.add(v.key);
  }
  const taken = new Set([...lines.map((s) => s.key), ...Object.keys(names)]);
  groups.forEach((g, gi) => {
    if (keyOfGroup.has(gi)) return;
    const moved = new Map<string, number>();
    for (const m of g.members) {
      const s = samples[m] as VoiceSample;
      if (s.pinned) moved.set(s.key, (moved.get(s.key) ?? 0) + 1);
    }
    let key: string | null = null;
    let most = 0;
    for (const [k, n] of moved) {
      if (n > most) {
        most = n;
        key = k;
      }
    }
    if (key === null) {
      key = nextVoiceKey(taken);
      taken.add(key);
    }
    keyOfGroup.set(gi, key);
  });

  const keys = new Map<number, string>();
  groups.forEach((g, gi) => {
    const key = keyOfGroup.get(gi) as string;
    for (const m of g.members) keys.set((samples[m] as VoiceSample).at, key);
  });
  const supported = new Set([...keyOfGroup.values(), ...protectedKeys.values()]);
  for (const line of lines) {
    if (protectedPerson(line) === null) continue;
    keys.set(line.at, line.key);
    if (consolidate) supported.add(line.key);
  }
  for (const i of short) {
    const s = samples[i] as VoiceSample;
    let bestKey: string | null = null;
    const orphan = consolidate && !supported.has(s.key);
    let most = counted || orphan ? Number.NEGATIVE_INFINITY : SHORT_MATCH;
    groups.forEach((g, gi) => {
      if (!g.weight) return;
      const v = dot(g.sum, s.vector) / g.weight;
      if (v >= most) {
        most = v;
        bestKey = keyOfGroup.get(gi) as string;
      }
    });
    keys.set(s.at, bestKey ?? s.key);
  }
  if (input.followTurns) {
    const heard: VoiceLine[] = [];
    for (const line of [...lines].sort((x, y) => x.at - y.at)) {
      if (!keys.has(line.at)) {
        const turn = turnVoice(heard, line.at);
        if (turn !== null) keys.set(line.at, turn);
      }
      heard.push({ ...line, key: keys.get(line.at) ?? line.key });
    }
  }
  if (counted || (consolidate && groups.length)) {
    const anchors = groups.flatMap((g) => g.members.map((m) => samples[m] as VoiceSample));
    const fallback = anchors[0]?.key ?? supported.values().next().value ?? lines[0]?.key;
    for (const line of lines) {
      const key = keys.get(line.at);
      if ((counted && key !== undefined) || supported.has(key ?? line.key)) continue;
      let nearest: string | undefined = fallback;
      let distance = Number.POSITIVE_INFINITY;
      const mid = line.at + line.ms / 2;
      for (const anchor of anchors) {
        const delta = Math.abs(mid - (anchor.at + anchor.ms / 2));
        if (delta >= distance) continue;
        distance = delta;
        nearest = keys.get(anchor.at);
      }
      if (nearest !== undefined) keys.set(line.at, nearest);
    }
  }
  return keys;
}
