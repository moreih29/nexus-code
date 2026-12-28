import { expect, test } from "bun:test";
import { FAILURE, shownFailure } from "../../../../../src/renderer/services/chat/failure-text";
import en from "../../../../../src/shared/i18n/locales/en/common.json";
import ko from "../../../../../src/shared/i18n/locales/ko/common.json";

test("every known failure has words in each language", () => {
  const names = Object.keys(FAILURE).sort();
  expect(Object.keys(en.chat.problem).sort()).toEqual(names);
  expect(Object.keys(ko.chat.problem).sort()).toEqual(names);
});

test("a known failure is shown in the app's words and any other as it came", () => {
  expect(shownFailure(FAILURE.codexNotRunning)).toBe(en.chat.problem.codexNotRunning);
  expect(shownFailure("API Error: overloaded")).toBe("API Error: overloaded");
});

test("a conversation whose record is gone says so, whichever agent told it", () => {
  const { gone } = en.chat.phase;
  const claude = "No conversation found with session ID: 810b3629-0e0a-48bb-9d6a-20f4062f77d9";
  expect(shownFailure(claude)).toBe(gone);
  expect(shownFailure(claude, "claude")).toBe(gone);
  expect(shownFailure("no rollout found for thread id 1", "codex")).toBe(gone);
});

test("a program that could not start is told without the agent's own words", () => {
  const text = "chat.start: /opt/claude: no such file or directory";
  expect(shownFailure(text, "claude")).toBe(en.chat.phase.failed);
  expect(shownFailure(text, "codex")).toBe(en.chat.codex.failed);
});

test("a program that exited is named only when the chat's agent is known", () => {
  const text = "the program exited (code 1)";
  expect(shownFailure(text, "codex")).toBe("Codex exited");
  expect(shownFailure(text)).toBe(en.chat.problem.programGone);
});
