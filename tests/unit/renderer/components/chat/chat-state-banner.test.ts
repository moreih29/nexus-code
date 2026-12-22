import { expect, mock, test } from "bun:test";
import {
  conversationGone,
  openShownChat,
  whyNotRunning,
} from "../../../../../src/renderer/services/chat/conversation-gone";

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

const GONE = { code: 1, stderrTail: "No conversation found with session ID: 1111\n" };

test("showing a tab again does not start a conversation that is gone, but any other failure", async () => {
  const chat = (phase: string, exit?: typeof GONE) => ({
    state: { phase, error: "the program exited", model: { exit } },
    open: mock(async () => {}),
  });
  const gone = chat("failed", GONE);
  await openShownChat(gone);
  expect(gone.open).not.toHaveBeenCalled();
  for (const other of [chat("failed"), chat("idle")]) {
    await openShownChat(other);
    expect(other.open).toHaveBeenCalledTimes(1);
  }
});

test("a message to a conversation that is gone is refused with that reason", () => {
  const why = (exit?: typeof GONE) =>
    whyNotRunning({ state: { phase: "failed", model: { exit } } }, "Claude is not running");
  expect(why()).toBe("Claude is not running");
  expect(why(GONE)).not.toBe("Claude is not running");
});
