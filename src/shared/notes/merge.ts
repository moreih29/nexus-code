import type { DocNode } from "./markdown";
import type { TranscriptFile, TranscriptRecording } from "./transcript";

interface Block {
  key: string;
  node: DocNode;
}

const blocksOf = (doc: DocNode): Block[] =>
  (doc.content ?? []).map((node) => ({ key: JSON.stringify(node), node }));

export function sharedEnds<T>(a: readonly T[], b: readonly T[], same: (a: T, b: T) => boolean) {
  const most = Math.min(a.length, b.length);
  let start = 0;
  while (start < most && same(a[start] as T, b[start] as T)) start++;
  let end = 0;
  while (end < most - start && same(a[a.length - 1 - end] as T, b[b.length - 1 - end] as T)) end++;
  return { start, end };
}

function keptFrom(base: readonly Block[], other: readonly Block[]): Map<number, number> {
  const { start, end } = sharedEnds(base, other, (a, b) => a.key === b.key);
  const kept = new Map<number, number>();
  for (let i = 0; i < start; i++) kept.set(i, i);
  for (let i = 1; i <= end; i++) kept.set(base.length - i, other.length - i);
  const rows = base.length - start - end;
  const columns = other.length - start - end;
  const lengths = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
  const at = (row: number, column: number) => lengths[row]?.[column] ?? 0;
  const equal = (row: number, column: number) =>
    base[start + row]?.key === other[start + column]?.key;
  for (let row = rows - 1; row >= 0; row--) {
    const line = lengths[row] as Uint32Array;
    for (let column = columns - 1; column >= 0; column--) {
      line[column] = equal(row, column)
        ? at(row + 1, column + 1) + 1
        : Math.max(at(row + 1, column), at(row, column + 1));
    }
  }
  for (let row = 0, column = 0; row < rows && column < columns; ) {
    if (equal(row, column)) kept.set(start + row++, start + column++);
    else if (at(row + 1, column) >= at(row, column + 1)) row++;
    else column++;
  }
  return kept;
}

const sameBlocks = (a: readonly Block[], b: readonly Block[]) =>
  a.length === b.length && a.every((block, i) => block.key === b[i]?.key);

export function mergeDocs(baseDoc: DocNode, mineDoc: DocNode, theirsDoc: DocNode): DocNode {
  const [base, mine, theirs] = [blocksOf(baseDoc), blocksOf(mineDoc), blocksOf(theirsDoc)];
  if (sameBlocks(base, theirs) || sameBlocks(mine, theirs)) return mineDoc;
  if (sameBlocks(base, mine)) return theirsDoc;
  const inMine = keptFrom(base, mine);
  const inTheirs = keptFrom(base, theirs);
  const merged: Block[] = [];
  let from = { base: 0, mine: 0, theirs: 0 };
  const settle = (to: typeof from) => {
    const was = base.slice(from.base, to.base);
    const my = mine.slice(from.mine, to.mine);
    const their = theirs.slice(from.theirs, to.theirs);
    if (sameBlocks(was, their)) merged.push(...my);
    else if (sameBlocks(was, my)) merged.push(...their);
    else {
      const known = new Set([...was, ...their].map(({ key }) => key));
      merged.push(...their, ...my.filter(({ key }) => !known.has(key)));
    }
  };
  for (let i = 0; i < base.length; i++) {
    const my = inMine.get(i);
    const their = inTheirs.get(i);
    if (my === undefined || their === undefined) continue;
    settle({ base: i, mine: my, theirs: their });
    merged.push(base[i] as Block);
    from = { base: i + 1, mine: my + 1, theirs: their + 1 };
  }
  settle({ base: base.length, mine: mine.length, theirs: theirs.length });
  return { ...theirsDoc, content: merged.map(({ node }) => node) };
}

function mergeRecording(
  base: TranscriptRecording | undefined,
  mine: TranscriptRecording,
  theirs: TranscriptRecording,
): TranscriptRecording {
  const merged: Record<string, unknown> = { ...theirs };
  const fields = { ...base, ...mine } as Record<string, unknown>;
  for (const field of Object.keys(fields)) {
    const was = base?.[field as keyof TranscriptRecording];
    const now = mine[field as keyof TranscriptRecording];
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    if (now === undefined) delete merged[field];
    else merged[field] = now;
  }
  return merged as unknown as TranscriptRecording;
}

export function mergeTranscripts(
  base: TranscriptFile,
  mine: TranscriptFile,
  theirs: TranscriptFile,
): TranscriptFile {
  const was = new Map(base.recordings.map((recording) => [recording.id, recording]));
  const my = new Map(mine.recordings.map((recording) => [recording.id, recording]));
  const stored = new Set(theirs.recordings.map(({ id }) => id));
  const recordings = theirs.recordings.flatMap((their) => {
    const before = was.get(their.id);
    const now = my.get(their.id);
    if (!now) return before ? [] : [their];
    return now === before ? [their] : [mergeRecording(before, now, their)];
  });
  const added = mine.recordings.filter(({ id }) => !stored.has(id) && !was.has(id));
  return { ...theirs, recordings: [...recordings, ...added] };
}
