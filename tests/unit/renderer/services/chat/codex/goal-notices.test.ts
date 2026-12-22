import { describe, expect, test } from "bun:test";
import {
  applyCodexLines,
  type CodexModel,
  emptyCodexModel,
} from "../../../../../../src/renderer/services/chat/codex/model";
import { isSaid } from "../../../../../../src/renderer/services/chat/codex/model-typed";
import type { ChatLine } from "../../../../../../src/renderer/services/chat/model";

const T = "thr_1";
let seq = 0;
const line = (dir: "in" | "out", message: unknown, at = 100_500): ChatLine => ({
  seq: ++seq,
  dir,
  message,
  at,
});
const ask = (id: number, method: string, params: object = {}, at?: number) =>
  line("in", { id, method, params: { threadId: T, ...params } }, at);
const answer = (id: number, result: unknown, at?: number) => line("out", { id, result }, at);
const note = (method: string, params: object, at?: number) =>
  line("out", { method, params: { threadId: T, ...params } }, at);
const goal = (over: object = {}) => ({
  threadId: T,
  objective: "ship it",
  status: "active",
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 0,
  createdAt: 100,
  updatedAt: 100,
  ...over,
});
const run = (lines: ChatLine[] | (() => ChatLine[]), from: CodexModel = emptyCodexModel()) =>
  applyCodexLines(from, typeof lines === "function" ? lines() : lines, 100_500);
const shown = (m: CodexModel) =>
  m.items.map((item) =>
    item.kind === "notice"
      ? `${item.code}:${item.detail}`
      : item.kind === "user"
        ? `user:${item.text}`
        : item.kind,
  );
const turn = (id: string, startedAt: number) => ({
  id,
  status: "completed",
  startedAt,
  items: [
    { type: "userMessage", id: `${id}-u`, content: [{ type: "text", text: id }] },
    { type: "agentMessage", id: `${id}-a`, text: "ok" },
  ],
});
const opened = () => run([ask(1, "thread/start"), answer(1, { thread: { id: T, turns: [] } })]);
const set = (from: CodexModel) =>
  run(
    () => [
      ask(2, "thread/goal/set", { objective: "ship it", status: "active", origin: "user" }),
      answer(2, { goal: goal() }),
      note("thread/goal/updated", { goal: goal() }),
    ],
    from,
  );

describe("a Codex goal in the conversation", () => {
  test("shows what was typed and one notice, though Codex tells it twice", () => {
    expect(shown(set(opened()))).toEqual(["user:/goal ship it", "goal_set:ship it"]);
  });

  test("is told met once, whatever Codex reports after", () => {
    const done = goal({ status: "complete", updatedAt: 160 });
    const model = run(
      () => [
        note("thread/goal/updated", { goal: goal({ tokensUsed: 5 }) }),
        note("thread/goal/updated", { goal: done }),
        note("thread/goal/updated", { goal: { ...done, tokensUsed: 9 } }),
      ],
      set(opened()),
    );
    expect(shown(model)).toEqual(["user:/goal ship it", "goal_set:ship it", "goal_met:ship it"]);
  });

  test("shows clearing once, and nothing cleared when there was no goal", () => {
    const cleared = run(
      () => [
        ask(3, "thread/goal/clear"),
        answer(3, { cleared: true }),
        note("thread/goal/cleared", {}),
      ],
      set(opened()),
    );
    expect(shown(cleared).slice(2)).toEqual(["user:/goal clear", "goal_cleared:ship it"]);
    const none = run(() => [ask(4, "thread/goal/clear"), answer(4, { cleared: false })], opened());
    expect(shown(none)).toEqual(["user:/goal clear"]);
  });

  test("a second goal gets its own notice, and pausing gets none", () => {
    const model = run(
      () => [
        ask(5, "thread/goal/set", { status: "paused" }),
        answer(5, { goal: goal({ status: "paused" }) }),
        ask(6, "thread/goal/set", { objective: "ship it", status: "active" }),
        answer(6, { goal: goal({ createdAt: 200 }) }),
      ],
      set(opened()),
    );
    expect(shown(model).slice(2)).toEqual([
      "user:/goal pause",
      "user:/goal ship it",
      "goal_set:ship it",
    ]);
  });

  test("comes back between the turns it was set and met in", () => {
    const model = run([
      ask(1, "thread/resume"),
      answer(1, {
        thread: { id: T, turns: [turn("one", 50), turn("two", 120), turn("three", 200)] },
      }),
      ask(2, "thread/goal/get"),
      answer(2, { goal: goal({ status: "complete", updatedAt: 160 }) }),
    ]);
    expect(shown(model)).toEqual([
      "user:one",
      "assistant",
      "goal_set:ship it",
      "user:two",
      "assistant",
      "goal_met:ship it",
      "user:three",
      "assistant",
    ]);
  });

  test("waits for the page of history it was set in", () => {
    const page = { sortDirection: "desc", itemsView: "full" };
    const recent = run([
      ask(1, "thread/resume"),
      answer(1, { thread: { id: T, turns: [] } }),
      ask(2, "thread/goal/get"),
      ask(3, "thread/turns/list", page),
      answer(2, { goal: goal() }),
      answer(3, { data: [turn("three", 200)], nextCursor: "older" }),
    ]);
    expect(shown(recent)).toEqual(["user:three", "assistant"]);
    const all = run(
      [
        ask(4, "thread/turns/list", { ...page, cursor: "older" }),
        answer(4, { data: [turn("two", 120), turn("one", 50)], nextCursor: null }),
      ],
      recent,
    );
    expect(shown(all)).toEqual([
      "user:one",
      "assistant",
      "goal_set:ship it",
      "user:two",
      "assistant",
      "user:three",
      "assistant",
    ]);
  });
});

describe("a command Codex takes as a request", () => {
  test("shows as it was typed, and is no message that names the tab", () => {
    const model = run(
      () => [
        ask(7, "review/start", { target: { type: "custom", instructions: "the parser" } }),
        ask(8, "review/start", { target: { type: "uncommittedChanges" } }),
        ask(9, "thread/compact/start"),
        ask(10, "thread/goal/set", { threadId: "another", objective: "not here" }),
      ],
      opened(),
    );
    expect(shown(model)).toEqual(["user:/review the parser", "user:/review", "user:/compact"]);
    expect(model.items.some(isSaid)).toBe(false);
  });
});
