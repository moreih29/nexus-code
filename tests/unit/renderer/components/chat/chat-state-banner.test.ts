import { expect, test } from "bun:test";
import { conversationGone } from "../../../../../src/renderer/components/chat/chat-state-banner";

test.each([
  { error: "invalid paginated history lineage for 019a: missing source rollout" },
  { error: "no rollout found for thread id 019a" },
  {
    error: "Claude exited during startup",
    exit: { code: 1, stderrTail: "No conversation found with session ID: 1111\n" },
  },
  { error: "session 1111 is not in the profile that kept it" },
])("a start that failed as its conversation is gone is told from others: %o", (status) => {
  expect(conversationGone(status)).toBe(true);
});

test("another failure is not taken for a missing conversation", () => {
  expect(conversationGone({ error: "Codex did not answer thread/resume in time" })).toBe(false);
  expect(conversationGone({ exit: { code: 1, stderrTail: "no such file or directory" } })).toBe(
    false,
  );
});
