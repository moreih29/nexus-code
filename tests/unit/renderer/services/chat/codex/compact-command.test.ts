import { expect, test } from "bun:test";
import type { CodexController } from "../../../../../../src/renderer/services/chat/codex/controller";
import {
  type CodexModel,
  emptyCodexModel,
  withAskedCompaction,
} from "../../../../../../src/renderer/services/chat/codex/model";
import {
  type CodexCommandContext,
  runCodexCommand,
} from "../../../../../../src/renderer/services/chat/codex/run-command";

function fakeController({
  starting,
  running = false,
  threadId = "thread-1",
}: {
  starting: Promise<void>;
  running?: boolean;
  threadId?: string | null;
}) {
  const events: string[] = [];
  let asked = false;
  const controller = {
    model: { ...emptyCodexModel(), running } as CodexModel,
    markCompactAsked(on: boolean) {
      asked = on;
      events.push(on ? "asked" : "settled");
    },
    async prepareSend() {
      events.push(`starting asked=${asked}`);
      await starting;
    },
    currentThread: () => threadId,
    async ask(method: string) {
      events.push(`${method} asked=${asked}`);
      return {};
    },
  };
  const context = {
    controller: controller as unknown as CodexController,
    workspaceId: "w",
    tabId: "t",
    cwd: "/repo",
    rootPath: "/repo",
    openFileTab: () => {},
  } as unknown as CodexCommandContext;
  return { events, context };
}

test("marks compaction as asked while Codex starts and until the request is sent", async () => {
  const { events, context } = fakeController({ starting: Promise.resolve() });
  await runCodexCommand({ name: "compact", args: "" }, context);
  expect(events).toEqual([
    "asked",
    "starting asked=true",
    "thread/compact/start asked=true",
    "settled",
  ]);
});

test("settles the asked compaction when Codex fails to start", async () => {
  const { events, context } = fakeController({ starting: Promise.reject(new Error("down")) });
  await expect(runCodexCommand({ name: "compact", args: "" }, context)).rejects.toThrow("down");
  expect(events).toEqual(["asked", "starting asked=true", "settled"]);
});

test("settles the asked compaction when a turn is already running", async () => {
  const { events, context } = fakeController({ starting: Promise.resolve(), running: true });
  await runCodexCommand({ name: "compact", args: "" }, context);
  expect(events).toEqual(["asked", "starting asked=true", "settled"]);
});

test("shows an asked compaction until the model reports its own turn", () => {
  const idle = emptyCodexModel();
  expect(withAskedCompaction(idle, undefined)).toBe(idle);
  const shown = withAskedCompaction(idle, 500);
  expect(shown.running).toBe(true);
  expect(shown.turn).toMatchObject({ startedAt: 500, status: "compacting" });
  const busy = { ...idle, running: true, turn: { outputTokens: 3, thinkingTokens: 0 } };
  expect(withAskedCompaction(busy, 500)).toBe(busy);
});
