import { expect, test } from "bun:test";
import { takeAt } from "../../../../../src/renderer/components/notes/meeting-panel";
import { reviewPlan } from "../../../../../src/renderer/components/notes/summary-review";
import { summaryBlocks } from "../../../../../src/shared/notes/summary-blocks";
import type { TranscriptRecording } from "../../../../../src/shared/notes/transcript";

const recording: TranscriptRecording = {
  id: "r000000abcd",
  startedAt: 0,
  language: "ko",
  speakers: {},
  lines: [{ startMs: 500, endMs: 2000, speaker: "1", text: "원문" }],
  takes: [0, 10000].map((offsetMs, i) => ({
    offsetMs,
    file: `recordings/r000000abcd-${i}.webm`,
    seconds: 10,
    pass: "none",
  })),
};
test("replay uses the correct take and audio removal disables it", () => {
  expect(takeAt(recording, 9999)?.offsetMs).toBe(0);
  expect(takeAt(recording, 10000)?.offsetMs).toBe(10000);
  expect(takeAt({ ...recording, audioRemoved: true }, 500)).toBeUndefined();
});
test("review retains edited text and connected tasks and avoids duplicating the same task", () => {
  const output = { summary: ["이전 문구"], todos: [{ text: "테스트", speaker: "S1", atMs: 500 }] };
  const before = summaryBlocks(recording, output, "ko");
  const task = before.at(-1)!;
  task.content![0].attrs = { ...task.content![0].attrs, nexusLink: "task", checked: true };
  const edited = before[2];
  edited.content![0].content![0].content![0].text = "직접 수정";
  const next = summaryBlocks(recording, { ...output, summary: ["새 요약"] }, "ko");
  const plan = reviewPlan(before, next, `summary:${recording.id}`);
  expect(plan.remove.has(edited)).toBe(false);
  expect(plan.remove.has(task)).toBe(false);
  expect(plan.remove.has(before[0])).toBe(true);
  expect(plan.next.some((b) => b.type === "taskList")).toBe(false);
});
