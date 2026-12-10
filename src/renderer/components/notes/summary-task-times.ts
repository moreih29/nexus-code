import type { DocNode } from "../../../shared/notes/markdown";
import { RECORDING_ID_RE } from "../../../shared/notes/transcript";
import { lineKey, type ReadRecording } from "./transcript-rows";

export type SummaryTaskTimes = ReadonlyMap<string, ReadonlySet<number>>;

function recordingOf(origin: unknown): string | undefined {
  if (typeof origin !== "string" || !origin.startsWith("summary:")) return undefined;
  const id = origin.slice("summary:".length);
  return RECORDING_ID_RE.test(id) ? id : undefined;
}

export function summaryTaskTimes(doc: DocNode): SummaryTaskTimes {
  const byRecording = new Map<string, Set<number>>();
  const visit = (node: DocNode, inherited: string | undefined) => {
    const own = node.type === "taskItem" ? recordingOf(node.attrs?.nexusOrigin) : undefined;
    const id = own ?? inherited;
    const at = node.attrs?.nexusAt;
    if (
      id &&
      node.type === "taskItem" &&
      typeof at === "number" &&
      Number.isInteger(at) &&
      at >= 0
    ) {
      const times = byRecording.get(id) ?? new Set<number>();
      times.add(at);
      byRecording.set(id, times);
    }
    for (const child of node.content ?? []) visit(child, id);
  };
  for (const block of doc.content ?? []) {
    visit(block, block.type === "taskList" ? recordingOf(block.attrs?.nexusOrigin) : undefined);
  }
  return byRecording;
}

export function sameSummaryTaskTimes(a: SummaryTaskTimes, b: SummaryTaskTimes): boolean {
  if (a.size !== b.size) return false;
  for (const [id, times] of a) {
    const next = b.get(id);
    if (!next || times.size !== next.size || [...times].some((at) => !next.has(at))) return false;
  }
  return true;
}

export function summaryTaskRows(
  read: readonly ReadRecording[],
  byRecording: SummaryTaskTimes,
): Set<string> {
  const rows = new Set<string>();
  for (const { recording, lines } of read) {
    const times = byRecording.get(recording.id);
    if (!times) continue;
    for (const at of times) {
      const source = recording.lines.find((line) => Math.round(line.startMs) === at);
      if (!source) continue;
      const shown = lines.find(
        (line) =>
          line.speaker === source.speaker &&
          line.startMs <= source.startMs &&
          source.startMs <= line.endMs,
      );
      if (shown) rows.add(lineKey(recording.id, shown));
    }
  }
  return rows;
}
