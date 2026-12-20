import { expect, test } from "bun:test";
import {
  applyCodexLine,
  emptyCodexModel,
} from "../../../../../../src/renderer/services/chat/codex/model";
import {
  CodexReplyTooLongError,
  requestTurnsPage,
  widerTurnPage,
} from "../../../../../../src/renderer/services/chat/codex/turn-pages";
import type { ChatLine } from "../../../../../../src/renderer/services/chat/model";

const turn = (id: string) => ({
  id,
  status: "completed",
  items: [
    { type: "userMessage", id: `${id}-prompt`, content: [{ type: "text", text: `${id}?` }] },
    { type: "agentMessage", id: `${id}-answer`, text: `${id}!` },
  ],
});

const window = { threadId: "t1", sortDirection: "desc", itemsView: "full", limit: 20 };

function harness() {
  let seq = 0;
  let model = { ...emptyCodexModel(), appServerVersion: "0.170.0" };
  const line = (dir: ChatLine["dir"], message: Record<string, unknown>) => {
    model = applyCodexLine(model, { seq: ++seq, dir, message } as ChatLine) as typeof model;
  };
  const send = (id: string, method: string, params = {}) => line("in", { id, method, params });
  const reply = (id: string, result: unknown) => line("out", { id, result });
  send("resume", "thread/resume", { threadId: "t1", excludeTurns: true });
  reply("resume", { thread: { id: "t1" } });
  return {
    line,
    send,
    reply,
    get model() {
      return model;
    },
    texts: () => model.items.flatMap((item) => (item.kind === "user" ? [item.text] : [])).join(" "),
  };
}

test("the newest turns are shown first and earlier pages go before them", () => {
  const h = harness();
  h.send("p1", "thread/turns/list", window);
  h.reply("p1", { data: [turn("d"), turn("c")], nextCursor: "more" });
  expect(h.texts()).toBe("c? d?");
  expect(h.model.history).toMatchObject({ threadId: "t1", nextCursor: "more" });
  expect(h.model.items.filter((item) => item.kind === "user").every((item) => item.forkable)).toBe(
    true,
  );

  h.send("p2", "thread/turns/list", { ...window, cursor: "more" });
  h.reply("p2", { data: [turn("b"), turn("a")], nextCursor: null });
  expect(h.texts()).toBe("a? b? c? d?");
  expect(h.model.history?.nextCursor).toBeNull();
  expect(new Set(h.model.items.map((item) => item.key)).size).toBe(h.model.items.length);
});

test("a page for a cursor that is not the next one changes nothing", () => {
  const h = harness();
  h.send("p1", "thread/turns/list", window);
  h.reply("p1", { data: [turn("d")], nextCursor: "more" });
  h.send("p2", "thread/turns/list", { ...window, cursor: "stale" });
  h.reply("p2", { data: [turn("a")], nextCursor: null });
  expect(h.texts()).toBe("d?");
  expect(h.model.history?.nextCursor).toBe("more");
});

test("a message sent while the first page is read stays after the history", () => {
  const h = harness();
  h.send("p1", "thread/turns/list", window);
  h.send("turn", "turn/start", {
    threadId: "t1",
    clientUserMessageId: "mine",
    input: [{ type: "text", text: "new" }],
  });
  h.reply("p1", { data: [turn("d")], nextCursor: null });
  expect(h.texts()).toBe("d? new");
});

test("reading the window again replaces what a cut log left, unless a turn runs", () => {
  const h = harness();
  h.send("p1", "thread/turns/list", window);
  h.reply("p1", { data: [turn("d")], nextCursor: "more" });
  h.send("p2", "thread/turns/list", window);
  h.reply("p2", { data: [turn("e"), turn("d")], nextCursor: "next" });
  expect(h.texts()).toBe("d? e?");
  expect(h.model.history?.nextCursor).toBe("next");

  h.send("p3", "thread/turns/list", window);
  h.send("turn", "turn/start", { threadId: "t1", input: [{ type: "text", text: "busy" }] });
  h.reply("p3", { data: [turn("z")], nextCursor: null });
  expect(h.texts()).toBe("d? e? busy");
  expect(h.model.history).toBeUndefined();
});

test("a dropped reply ends its own request without a notice", () => {
  const h = harness();
  h.send("p1", "thread/turns/list", window);
  h.line("sys", { event: "dropped", reason: "line too long", id: "p1" });
  expect(h.model.outgoing).toEqual({});
  expect(h.model.history).toBeUndefined();
  expect(h.model.items).toEqual([]);

  h.line("sys", { event: "dropped", reason: "line too long" });
  expect(h.model.items).toMatchObject([{ kind: "notice", code: "dropped" }]);
});

test("a subagent's turns are read as a page", () => {
  const h = harness();
  h.send("list", "thread/list", { parentThreadId: "t1" });
  h.reply("list", { data: [{ id: "child", parentThreadId: "t1", status: { type: "idle" } }] });
  h.send("meta", "thread/read", { threadId: "child", includeTurns: false });
  h.reply("meta", { thread: { id: "child", status: { type: "idle" } } });
  h.send("turns", "thread/turns/list", { ...window, threadId: "child" });
  h.reply("turns", { data: [turn("y"), turn("x")], nextCursor: null });
  expect(h.model.tasks.child).toMatchObject({ type: "codex_subagent", status: "completed" });
  expect(
    h.model.nativeTranscripts?.child?.flatMap((item) => (item.kind === "user" ? [item.text] : [])),
  ).toEqual(["x?", "y?"]);
  expect(h.model.items).toEqual([]);
});

test("a page too long to read is asked for again in smaller parts", async () => {
  const asked: unknown[] = [];
  const request = async (_method: string, params: Record<string, unknown>) => {
    asked.push([params.limit, params.itemsView]);
    if (params.itemsView === "full") throw new CodexReplyTooLongError();
    return { data: [] };
  };
  const read = await requestTurnsPage(
    request,
    { threadId: "t1" },
    { limit: 20, itemsView: "full" },
  );
  expect(asked).toEqual([
    [20, "full"],
    [5, "full"],
    [1, "full"],
    [1, "summary"],
  ]);
  expect(read.size).toEqual({ limit: 1, itemsView: "summary" });
  expect(widerTurnPage(read.size, 20)).toEqual({ limit: 1, itemsView: "full" });
  expect(widerTurnPage({ limit: 16, itemsView: "full" }, 20)).toEqual({
    limit: 20,
    itemsView: "full",
  });
  await expect(
    requestTurnsPage(
      async () => {
        throw new CodexReplyTooLongError();
      },
      {},
      { limit: 1, itemsView: "summary" },
    ),
  ).rejects.toThrow("too long");
  await expect(
    requestTurnsPage(
      async () => {
        throw new Error("thread not loaded");
      },
      {},
      { limit: 20, itemsView: "full" },
    ),
  ).rejects.toThrow("thread not loaded");
});
