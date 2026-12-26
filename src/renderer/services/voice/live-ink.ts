export interface LiveRange {
  from: number;
  sharp: number;
  to: number;
}

export const FAINT_ALPHA = 0.42;
export const APPEAR_MS = 220;
export const SHARPEN_MS = 350;
const STAGGER_MS = 28;
const BURST_MS = 260;
const ALPHA_STEPS = 20;
const MAX_COMPARED = 40_000;
const ALWAYS = Number.NEGATIVE_INFINITY;
const NEVER = Number.POSITIVE_INFINITY;

interface Stroke {
  born: number;
  sharp: number;
}

export interface Ink {
  text: string;
  from: number;
  to: number;
  strokes: Stroke[];
}

export interface InkSpan {
  start: number;
  text: string;
  alpha: number;
}

export const NO_INK: Ink = { text: "", from: 0, to: 0, strokes: [] };

export function dryInk(text: string): Ink {
  return whole(
    writeInk(NO_INK, text, { from: text.length, sharp: text.length, to: text.length }, 0),
  );
}

export function joinInk(first: Ink | null, second: Ink | null): Ink {
  if (!first?.text || !second?.text) return whole(first?.text ? first : (second ?? NO_INK));
  return whole({
    ...first,
    text: `${first.text} ${second.text}`,
    strokes: [...first.strokes, { born: ALWAYS, sharp: ALWAYS }, ...second.strokes],
  });
}

export function restInk(before: Ink, text: string, now: number): Ink {
  const spaced = writeInk(
    whole(before),
    ` ${text}`,
    { from: 0, sharp: 0, to: text.length + 1 },
    now,
  );
  return whole({ ...spaced, text, strokes: spaced.strokes.slice(1) });
}

function whole(ink: Ink): Ink {
  return { ...ink, from: 0, to: ink.text.length };
}

const words = (text: string) => text.match(/\s*\S+|\s+$/gu) ?? [];

function keptWords(before: string[], after: string[]): [number, number][] {
  const kept: [number, number][] = [];
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) {
    kept.push([head, head]);
    head++;
  }
  const rows = before.length - head;
  const columns = after.length - head;
  if (rows * columns > MAX_COMPARED) return kept;
  const width = columns + 1;
  const common = new Uint16Array((rows + 1) * width);
  const at = (i: number, j: number) => common[i * width + j] ?? 0;
  const equal = (i: number, j: number) => before[head + i] === after[head + j];
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      common[i * width + j] = equal(i, j)
        ? at(i + 1, j + 1) + 1
        : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    if (equal(i, j)) kept.push([head + i++, head + j++]);
    else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  return kept;
}

function carried(before: Ink, heard: string): (Stroke | undefined)[] {
  const strokes = before.strokes.slice(before.from, before.to);
  const old = words(before.text.slice(before.from, before.to));
  const next = words(heard);
  const result: (Stroke | undefined)[] = [];
  let i = 0;
  let j = 0;
  let from = 0;
  for (const [keptOld, keptNext] of [...keptWords(old, next), [old.length, next.length] as const]) {
    const was = old.slice(i, keptOld).join("");
    const now = next.slice(j, keptNext).join("");
    let same = 0;
    while (same < was.length && same < now.length && was[same] === now[same]) same++;
    for (let k = 0; k < now.length; k++) result.push(k < same ? strokes[from + k] : undefined);
    from += was.length;
    const word = old[keptOld]?.length ?? 0;
    for (let k = 0; k < word; k++) result.push(strokes[from + k]);
    from += word;
    i = keptOld + 1;
    j = keptNext + 1;
  }
  return result;
}

export function writeInk(before: Ink, text: string, range: LiveRange, now: number): Ink {
  const clamp = (n: number) => Math.max(0, Math.min(text.length, n));
  const from = clamp(range.from);
  const to = clamp(Math.max(from, range.to));
  const kept = carried(before, text.slice(from, to));
  const added = kept.filter((stroke) => !stroke).length;
  const gap = Math.min(STAGGER_MS, BURST_MS / Math.max(1, added));
  let born = now;
  const strokes = Array.from(text, () => ({ born: ALWAYS, sharp: ALWAYS }));
  while (strokes.length < text.length) strokes.push({ born: ALWAYS, sharp: ALWAYS });
  for (let i = from; i < to; i++) {
    const old = kept[i - from];
    if (!old) born += gap;
    const start = old?.born ?? born;
    const settled = old && old.sharp !== NEVER ? old.sharp : Math.max(now, start);
    strokes[i] = { born: start, sharp: i < range.sharp ? settled : NEVER };
  }
  return { text, from, to, strokes };
}

const eased = (elapsed: number, length: number) => {
  const x = Math.max(0, Math.min(1, elapsed / length));
  return x * x * (3 - 2 * x);
};

export function inkSpans(ink: Ink, now: number): InkSpan[] {
  const spans: InkSpan[] = [];
  for (let i = 0; i < ink.strokes.length; i++) {
    const stroke = ink.strokes[i];
    if (!stroke) continue;
    const strength =
      stroke.sharp === NEVER
        ? FAINT_ALPHA
        : FAINT_ALPHA + (1 - FAINT_ALPHA) * eased(now - stroke.sharp, SHARPEN_MS);
    const shown = eased(now - stroke.born, APPEAR_MS) * strength;
    const alpha = strength === FAINT_ALPHA && shown === strength ? shown : round(shown);
    const last = spans.at(-1);
    const second = /[\uDC00-\uDFFF]/.test(ink.text[i] ?? "");
    if (last && (last.alpha === alpha || second)) last.text += ink.text[i];
    else spans.push({ start: i, text: ink.text[i] ?? "", alpha });
  }
  return spans;
}

const round = (alpha: number) => Math.round(alpha * ALPHA_STEPS) / ALPHA_STEPS;

export function inkDry(ink: Ink, now: number): boolean {
  return ink.strokes.every(
    ({ born, sharp }) => born + APPEAR_MS <= now && (sharp === NEVER || sharp + SHARPEN_MS <= now),
  );
}
