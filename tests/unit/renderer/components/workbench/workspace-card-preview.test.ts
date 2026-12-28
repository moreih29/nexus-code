import { expect, test } from "bun:test";
import { cardPreview } from "../../../../../src/renderer/components/workbench/card-preview";

const done = { status: "completed", message: "All tests pass.", since: 20 } as const;
const failed = { status: "error", message: "The build broke.", since: 10 } as const;

test("the text beside a workspace's status comes from a tab with that status", () => {
  expect(cardPreview([done, failed], { status: "error", estimated: false })).toBe(
    "The build broke.",
  );
  expect(cardPreview([done], { status: "error", estimated: false })).toBeNull();
  expect(cardPreview([done, failed], { status: "completed", estimated: false })).toBe(
    "All tests pass.",
  );
});

test("a status is not shown beside a reply it does not belong to, nor an estimated one", () => {
  expect(cardPreview([done], { status: "error", estimated: false, codex: true })).toBeNull();
  expect(cardPreview([done], { status: "running", estimated: true })).toBeNull();
});

test("without a status, or while Claude works, the latest reply is shown", () => {
  expect(cardPreview([failed, done], null)).toBe("All tests pass.");
  expect(cardPreview([failed, done], { status: "running", estimated: false })).toBe(
    "All tests pass.",
  );
});

test("a known failure is told in the app's words, an answer as it came", () => {
  const message = "No conversation found with session ID: 810b3629";
  const failed = cardPreview([{ status: "error", message, since: 1 }], {
    status: "error",
    estimated: false,
  });
  expect(failed).toStartWith("The record of this conversation was not found");
  expect(cardPreview([{ status: "completed", message, since: 1 }], null)).toBe(message);
});
