import { describe, expect, test } from "bun:test";
import type { DocNode } from "../../../../src/shared/notes/markdown";
import { mergeDocs, mergeTranscripts } from "../../../../src/shared/notes/merge";
import type { TranscriptRecording } from "../../../../src/shared/notes/transcript";

const doc = (...lines: string[]): DocNode => ({
  type: "doc",
  content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

describe("one note edited in two tabs", () => {
  test.each([
    ["different lines", ["a", "b", "c"], ["A", "b", "c"], ["a", "b", "C"], ["A", "b", "C"]],
    ["lines added at both ends", ["a"], ["0", "a"], ["a", "z"], ["0", "a", "z"]],
    ["a line removed here", ["a", "b", "c"], ["a", "c"], ["a", "b", "c", "d"], ["a", "c", "d"]],
    ["the same line", ["a", "b"], ["a", "mine"], ["a", "theirs"], ["a", "theirs", "mine"]],
    ["the same words typed twice", ["a"], ["a", "x"], ["a", "x"], ["a", "x"]],
    ["one side empty", [], ["mine"], ["theirs"], ["theirs", "mine"]],
  ])("keeps both for %s", (_name, base, mine, theirs, merged) => {
    expect(mergeDocs(doc(...base), doc(...mine), doc(...theirs))).toEqual(doc(...merged));
  });

  test("hands back the very document when only one side changed", () => {
    const [base, mine, theirs] = [doc("a"), doc("a", "b"), doc("c", "a")];
    expect(mergeDocs(base, mine, doc("a"))).toBe(mine);
    expect(mergeDocs(base, doc("a"), theirs)).toBe(theirs);
  });
});

test("a transcript changed in two windows keeps the fields each one changed", () => {
  const recording = (id: string): TranscriptRecording => ({
    id,
    startedAt: 1,
    language: "en",
    takes: [],
    speakers: {},
    lines: [],
  });
  const [one, removed, mineOnly, theirsOnly] = ["1", "2", "3", "4"].map(recording) as [
    TranscriptRecording,
    TranscriptRecording,
    TranscriptRecording,
    TranscriptRecording,
  ];
  const lines = [{ speaker: "1", startMs: 0, endMs: 1, text: "Hello" }];
  const merged = mergeTranscripts(
    { version: 1, recordings: [one, removed] },
    { version: 1, recordings: [{ ...one, speakers: { "1": "Pat" } }, removed, mineOnly] },
    { version: 1, recordings: [{ ...one, lines }, theirsOnly] },
  );
  expect(merged.recordings).toEqual([
    { ...one, lines, speakers: { "1": "Pat" } },
    theirsOnly,
    mineOnly,
  ]);
});
