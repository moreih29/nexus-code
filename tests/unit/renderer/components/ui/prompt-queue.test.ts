import { expect, test } from "bun:test";
import * as React from "react";
import { createPromptQueue } from "../../../../../src/renderer/components/ui/prompt-queue";

const internals = (
  React as unknown as {
    __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
  }
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

function read<T>(hook: () => T): T {
  const before = internals.H;
  internals.H = { useSyncExternalStore: (_subscribe: unknown, snapshot: () => T) => snapshot() };
  try {
    return hook();
  } finally {
    internals.H = before;
  }
}

test("an answered prompt keeps its words while it closes, until the next one opens", async () => {
  const prompts = createPromptQueue<{ filename: string }, string>("cancel");
  expect(read(prompts.useShown)).toBeNull();

  const first = prompts.ask({ filename: "a.txt" });
  expect(read(prompts.useShown)).toEqual({ filename: "a.txt" });
  prompts.answer("overwrite");
  expect(await first).toBe("overwrite");
  expect(read(prompts.useActive)).toBeNull();
  expect(read(prompts.useShown)).toEqual({ filename: "a.txt" });

  const second = prompts.ask({ filename: "b.txt" });
  expect(read(prompts.useShown)).toEqual({ filename: "b.txt" });
  prompts.dismiss(read(prompts.useActive));
  expect(await second).toBe("cancel");
});
