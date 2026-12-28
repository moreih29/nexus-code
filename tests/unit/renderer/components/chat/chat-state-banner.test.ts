import { expect, mock, test } from "bun:test";
import { failureDetails } from "../../../../../src/renderer/components/chat/chat-state-banner";
import {
  conversationGone,
  openShownChat,
  whyNotRunning,
} from "../../../../../src/renderer/services/chat/conversation-gone";
import { FAILURE } from "../../../../../src/renderer/services/chat/failure-text";
import en from "../../../../../src/shared/i18n/locales/en/common.json";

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

test("a banner's details keep the original text only where the words would repeat its headline", () => {
  const { failed, not_found } = en.chat.phase;
  const details = (error: string | undefined, headline = failed) =>
    failureDetails({ agent: "claude", error }, headline);
  const start = "chat.start: /opt/claude: no such file or directory";
  expect(details(start)).toBe(start);
  const missing = "claude was not found where the workspace runs";
  expect(details(missing, not_found)).toBe(missing);
  expect(details("the program exited (code 1)")).toBe(en.chat.notice.exited);
  expect(details(FAILURE.programGone)).toBe(en.chat.problem.programGone);
  expect(details("spawn EPERM")).toBe("spawn EPERM");
  expect(details(undefined)).toBeUndefined();
});
