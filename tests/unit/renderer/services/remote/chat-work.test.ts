import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  type ChatPanel,
  ChatPanelPatchSchema,
  ChatUpdateSchema,
  patchAgentItems,
  patchPanel,
  RPC_METHODS,
} from "../../../../../packages/remote-protocol/src";
import type { AssistantItem, TaskInfo } from "../../../../../src/renderer/services/chat/model";
import { emptyModel } from "../../../../../src/renderer/services/chat/model";
import type { AgentRow } from "../../../../../src/renderer/services/chat/panel";
import { emptyTabState, useChatStore } from "../../../../../src/renderer/services/chat/store";
import type { ChatSource } from "../../../../../src/renderer/services/remote/chat-page";
import { chatPanelOf } from "../../../../../src/renderer/services/remote/chat-panel";
import {
  type ChatChange,
  changesOf,
  sentOf,
  startChatWatch,
  stopChatWatch,
} from "../../../../../src/renderer/services/remote/chat-watch";
import {
  chatWorkItemOf,
  chatWorkOf,
  currentWork,
  panelPatchOf,
} from "../../../../../src/renderer/services/remote/chat-work";

type Reply = { ok: true; value: unknown } | { ok: false; kind: string; message: string };
let reply: (args: Record<string, unknown>) => Reply;
const asked: Record<string, unknown>[] = [];
mock.module("../../../../../src/renderer/ipc/client", () => ({
  ipcCallResult: async (_channel: string, _method: string, args: Record<string, unknown>) => {
    asked.push(args);
    return reply(args);
  },
}));
const { addWork, hiddenAgents, keepWork, missingWork, NO_WORK, readRestOfWork, taskOpener } =
  await import("../../../../../src/renderer/services/remote/peer-work");

const task = (id: number, status = "completed", over: Partial<TaskInfo> = {}): TaskInfo => ({
  taskId: `b${id}`,
  type: "local_bash",
  description: `build ${id}`,
  status,
  startedAt: id,
  ...(status === "running" ? {} : { endedAt: id + 1 }),
  ...over,
});

const agentTask = (id: number, status = "completed"): TaskInfo =>
  task(id, status, { type: "local_agent", toolUseId: `a${id}`, prompt: "look ".repeat(5_000) });

const sourceOf = (tasks: TaskInfo[]): ChatSource => ({
  agent: "claude",
  title: "T",
  chat: {
    ...emptyTabState(),
    model: { ...emptyModel(), tasks: Object.fromEntries(tasks.map((t) => [t.taskId, t])) },
  },
});

const many = (count: number) => Array.from({ length: count }, (_, i) => task(i));
const bounded = (tasks: TaskInfo[]) => chatPanelOf(sourceOf(tasks), 0, true);
const ids = (tasks: readonly { taskId: string }[]) => tasks.map((t) => t.taskId);

describe("a panel with only its current work", () => {
  test("has what runs and the five that ended last, and counts the rest", () => {
    const tasks = [
      task(0, "running"),
      task(1, "completed", { endedAt: 999 }),
      ...many(50).slice(2),
    ];
    const panel = bounded(tasks);
    expect(ids(panel.tasks)).toEqual(["b0", "b1", "b46", "b47", "b48", "b49"]);
    expect(panel.tasksTotal).toBe(50);
    expect(panel.agentsTotal).toBe(0);
  });

  test("stays small however many tasks and agents pile up", () => {
    const long = "x".repeat(20_000);
    const tasks = Array.from({ length: 500 }, (_, i) => [
      task(i, "completed", { description: long, summary: long }),
      agentTask(1_000 + i),
    ]).flat();
    const panel = bounded(tasks);
    expect(JSON.stringify(panel).length).toBeLessThan(15_000);
    expect(panel.agents).toHaveLength(5);
    expect(panel.agents[0]).not.toHaveProperty("prompt");
    expect(panel.agentsTotal).toBe(500);
  });

  test("one not asked for it is whole, without counts", () => {
    const panel = chatPanelOf(sourceOf(many(50)));
    expect(panel.tasks).toHaveLength(50);
    expect(panel).not.toHaveProperty("tasksTotal");
  });

  test("work without times keeps its latest", () => {
    const untimed = Array.from({ length: 8 }, (_, i) => ({ id: i, status: "completed" }));
    expect(currentWork(untimed).map((item) => item.id)).toEqual([3, 4, 5, 6, 7]);
  });
});

describe("a panel's changes", () => {
  const change = (was: TaskInfo[], now: TaskInfo[], work: boolean) =>
    changesOf(sentOf(sourceOf(was), 0, work), sentOf(sourceOf(now), 0, work), false, work);

  test("a watch that asked for it gets the fields that changed", () => {
    const was = [task(1, "running"), agentTask(2)];
    const now = [task(1), agentTask(2)];
    const patch = change(was, now, true);
    expect(patch).not.toHaveProperty("panel");
    expect(Object.keys(patch?.panelPatch?.set ?? {})).toEqual(["tasks"]);
    expect(change(was, now, false)?.panel?.tasks[0]?.status).toBe("completed");
    expect(change(now, now, true)).toBeNull();
  });

  test("applied after the wire, it gives the host's panel", () => {
    const was = { ...bounded([task(1, "running")]), costUsd: 1, twin: { tabId: "t2" } };
    const { twin: _gone, ...rest } = was;
    const now: ChatPanel = { ...rest, costUsd: 2 };
    const patch = panelPatchOf(JSON.stringify(was), JSON.stringify(now));
    expect(patch).toEqual({ set: { costUsd: 2 }, gone: ["twin"] });
    const wired = ChatUpdateSchema.parse({
      watchId: "w",
      rev: 1,
      total: 0,
      items: [],
      tools: {},
      tasks: {},
      agentItems: {},
      panelPatch: patch,
    }).panelPatch;
    expect(patchPanel(was, ChatPanelPatchSchema.parse(wired))).toEqual(now);
  });

  test("a field left undefined says nothing", () => {
    const panel = { ...bounded([]), twin: { tabId: "t2" } };
    expect(patchPanel(panel, { set: { twin: undefined } })).toEqual(panel);
  });
});

describe("a running task's progress", () => {
  const watched = async (work: boolean, change: (tick: number) => Partial<ChatSource>) => {
    let source = sourceOf([task(1, "running")]);
    const sent: ChatChange[] = [];
    startChatWatch(
      "w",
      () => source,
      10,
      (update) => sent.push(update),
      () => {},
      { work },
    );
    for (let tick = 0; tick < 12; tick++) {
      source = { ...source, ...change(tick) };
      useChatStore.setState((state) => ({ ...state }));
      await Bun.sleep(100);
    }
    stopChatWatch("w");
    return sent;
  };
  const progress = (tick: number) =>
    sourceOf([task(1, "running", { activity: `Reading file ${tick}` })]);

  test("goes out about once a second, whichever panel the watcher takes", async () => {
    const bounded = (await watched(true, progress)).filter((change) => change.panelPatch);
    const whole = (await watched(false, progress)).filter((change) => change.panel);
    for (const sent of [bounded, whole]) {
      expect(sent.length).toBeGreaterThanOrEqual(2);
      expect(sent.length).toBeLessThanOrEqual(3);
    }
  });

  test("does not hold back what else changed in the panel", async () => {
    const sent = await watched(true, (tick) => ({
      ...progress(tick),
      twin: `t${tick}`,
    }));
    expect(sent.filter((change) => change.panelPatch).length).toBeGreaterThan(8);
  });
});

describe("a subagent's messages", () => {
  const said = (key: string, text = key) =>
    ({ kind: "assistant", key, messageId: key, blocks: [{ type: "text", text }] }) as AssistantItem;
  const withAgent = (list: AssistantItem[]): ChatSource => {
    const source = sourceOf([]);
    const call = { type: "tool", toolUseId: "a1" };
    const items = [{ ...said("m1"), blocks: [call] }] as unknown as AssistantItem[];
    return {
      ...source,
      chat: { ...source.chat, model: { ...source.chat.model, items, agentItems: { a1: list } } },
    };
  };
  const first = said("s1");
  const second = said("s2");

  test("only the new ones go to a watch that asked for it", () => {
    const was = withAgent([first]);
    const now = { ...was, chat: withAgent([first, second]).chat };
    now.chat.model.items = was.chat.model.items;
    const bounded = changesOf(sentOf(was, 0, true), sentOf(now, 0, true), false, true);
    expect(bounded?.agentItems).toEqual({});
    expect(bounded?.agentItemChanges?.a1?.total).toBe(2);
    expect(bounded?.agentItemChanges?.a1?.items.map(({ index }) => index)).toEqual([1]);
    const whole = changesOf(sentOf(was, 0), sentOf(now, 0));
    expect(whole?.agentItems.a1).toHaveLength(2);
    expect(whole).not.toHaveProperty("agentItemChanges");
  });

  test("join the list a reader holds, and leave one it does not hold", () => {
    expect(patchAgentItems(["a", "b"], { total: 3, items: [{ index: 2, item: "c" }] })).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(patchAgentItems(["a", "b"], { total: 1, items: [] })).toEqual(["a"]);
    expect(patchAgentItems(undefined, { total: 1, items: [{ index: 0, item: "a" }] })).toEqual([
      "a",
    ]);
    expect(patchAgentItems(undefined, { total: 3, items: [{ index: 2, item: "c" }] })).toBeNull();
  });
});

describe("reading the rest", () => {
  test("a page at a time, back from the end", () => {
    const source = sourceOf(many(12));
    const last = chatWorkOf(source, { kind: "tasks", limit: 5 });
    expect([last.start, last.total, ids(last.tasks)]).toEqual([
      7,
      12,
      ["b7", "b8", "b9", "b10", "b11"],
    ]);
    const first = chatWorkOf(source, { kind: "tasks", before: 3, limit: 5 });
    expect([first.start, ids(first.tasks)]).toEqual([0, ["b0", "b1", "b2"]]);
    expect(chatWorkOf(source, { kind: "agents" })).toEqual({
      start: 0,
      total: 0,
      tasks: [],
      agents: [],
    });
    expect(RPC_METHODS["chat.work"].result.parse(last)).toEqual(last);
  });

  test("one item comes whole, with an agent's prompt", () => {
    const long = "x".repeat(9_000);
    const source = sourceOf([task(1, "completed", { description: long }), agentTask(2)]);
    expect(chatWorkItemOf(source, { kind: "tasks", id: "b1" })?.task?.description).toBe(long);
    expect(chatWorkItemOf(source, { kind: "agents", id: "a2" })?.agent?.prompt).toHaveLength(
      25_000,
    );
    expect(chatWorkItemOf(source, { kind: "tasks", id: "a2" })).toBeNull();
  });
});

describe("a reader's work", () => {
  const ref = { deviceId: "d1", workspaceId: "w1", tabId: "t1" };
  const read = (tasks: TaskInfo[], limit?: number, before?: number) =>
    chatWorkOf(sourceOf(tasks), {
      kind: "tasks",
      ...(limit ? { limit } : {}),
      ...(before !== undefined ? { before } : {}),
    });

  beforeEach(() => {
    asked.length = 0;
  });

  test("joins the pages with the panel, each once", async () => {
    const tasks = many(12);
    const panel = bounded(tasks);
    let kept = keepWork(NO_WORK, panel);
    expect(missingWork(kept, panel)).toEqual({ tasks: 7, agents: 0 });
    reply = (args) => ({ ok: true, value: read(tasks, 4, args.before as number | undefined) });
    await readRestOfWork(ref, "tasks", (page) => {
      kept = addWork(kept, page);
      return missingWork(kept, panel).tasks > 0;
    });
    expect(asked.map((args) => args.before)).toEqual([undefined, 8, 4]);
    expect(new Set(ids(kept.tasks)).size).toBe(12);
    expect(kept.tasks).toHaveLength(12);
  });

  test("stops where the other device does not answer", async () => {
    reply = () => ({ ok: false, kind: "unavailable", message: "gone" });
    await readRestOfWork(ref, "tasks", () => true);
    expect(asked).toHaveLength(1);
  });

  test("keeps what ended and left the panel; what still ran then is read again", () => {
    const before = keepWork(NO_WORK, bounded([task(0), task(1, "running")]));
    const now = bounded([task(0), task(1), ...many(9).slice(2)]);
    const kept = keepWork(before, now);
    expect(ids(kept.tasks)).toContain("b0");
    expect(ids(kept.tasks)).not.toContain("b1");
    expect(missingWork(kept, now).tasks).toBe(3);
  });

  test("a conversation cut short or an older host has only its panel", () => {
    const before = keepWork(NO_WORK, bounded(many(5)));
    expect(ids(keepWork(before, bounded([task(9)])).tasks)).toEqual(["b9"]);
    const whole = chatPanelOf(sourceOf(many(3)));
    expect(missingWork(keepWork(before, whole), whole)).toEqual({ tasks: 0, agents: 0 });
  });

  test("a task out of the panel is read before it is shown", async () => {
    const panel = bounded(many(12));
    const steps: string[] = [];
    const rest = {
      missing: { tasks: 7, agents: 0 },
      load: async () => void steps.push("load"),
    };
    const open = (id: string) => void steps.push(id);
    taskOpener(panel, rest, { taskId: "b11" }, open)?.();
    taskOpener(panel, rest, { taskId: "b1" }, open)?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(steps).toEqual(["b11", "load", "b1"]);
    const all = { ...rest, missing: { tasks: 0, agents: 0 } };
    expect(taskOpener(panel, all, { taskId: "gone" }, open)).toBeUndefined();
  });

  test("agents known from the messages are not counted twice", () => {
    const panel = bounded(Array.from({ length: 9 }, (_, i) => agentTask(i)));
    const rest = { missing: { tasks: 0, agents: 4 }, load: async () => {} };
    const row = (toolUseId: string) => ({ toolUseId }) as AgentRow;
    expect(hiddenAgents(rest, panel, [row("a8"), row("a0")])).toBe(3);
  });
});
