import { expect, test } from "bun:test";
import { WorkingChats } from "../../../../src/main/features/chat/working-chats";

test("a Claude chat works until its turn and its background tasks end", () => {
  const chats = new WorkingChats();
  const hear = (message: Record<string, unknown>) => chats.heard("w", "a", message);
  hear({ type: "system", subtype: "init" });
  expect(chats.count()).toBe(0);
  hear({ type: "assistant" });
  hear({ type: "system", subtype: "task_started", task_id: "t1" });
  hear({ type: "result" });
  expect(chats.count()).toBe(1);
  hear({ type: "assistant", parent_tool_use_id: "tool" });
  hear({ type: "system", subtype: "task_notification", task_id: "t1" });
  expect(chats.count()).toBe(0);
});

test("a Codex chat works until each of its threads ends, or its program does", () => {
  const chats = new WorkingChats();
  const turn = (state: string, threadId: string) =>
    chats.heard("w", "b", { method: `turn/${state}`, params: { threadId } });
  turn("started", "one");
  turn("started", "two");
  turn("completed", "one");
  expect(chats.count()).toBe(1);
  turn("completed", "two");
  expect(chats.count()).toBe(0);
  turn("started", "one");
  chats.stopped("w", "b");
  expect(chats.count()).toBe(0);
  turn("started", "one");
  chats.forgetWorkspace("w");
  expect(chats.count()).toBe(0);
});
