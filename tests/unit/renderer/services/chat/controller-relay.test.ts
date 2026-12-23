import { afterEach, describe, expect, mock, test } from "bun:test";
import type { RelayedMessage } from "../../../../../src/shared/chat/relay";

const steps: string[] = [];
const written: Record<string, unknown>[] = [];
let answer: ((message: Record<string, unknown>) => void) | undefined;

const realIpc = await import("../../../../../src/renderer/ipc/client");
mock.module("../../../../../src/renderer/ipc/client", () => ({
  ...realIpc,
  ipcListen: () => () => {},
  ipcCallResult: (_channel: string, method: string, args: Record<string, unknown>) => {
    if (method === "send") {
      const message = args.message as Record<string, unknown>;
      written.push(message);
      steps.push(`send:${String(message.method ?? message.type)}`);
      answer?.(message);
    }
    return Promise.resolve({ ok: true, value: undefined });
  },
}));

const { ChatController } = await import(
  "../../../../../src/renderer/services/chat/claude/controller"
);
const { CodexController } = await import(
  "../../../../../src/renderer/services/chat/codex/controller"
);
const { useChatStore } = await import("../../../../../src/renderer/services/chat/store");
const { useTabsStore } = await import("../../../../../src/renderer/state/stores/tabs");

const FROM = { kind: "tab", agent: "codex", name: "Plan", workspaceId: "ws", tabId: "t0" } as const;
const HEADER =
  '[nexus] The "Plan" tab (Codex) sent this, not the user. ' +
  "Your answer here is what it reads if it waits; to write to it later: nexus chat send t0 --workspace ws -";

let seq = 0;
const live: { dispose: () => void }[] = [];

afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
  steps.length = 0;
  written.length = 0;
  answer = undefined;
});

describe("a message another agent sends a Claude tab", () => {
  test("is led by the line, kept by its uuid before it is written, and titles the tab by itself", async () => {
    const records: RelayedMessage[] = [];
    const titles: string[] = [];
    const c = new ChatController(
      { workspaceId: "ws-relay", tabId: `t${++seq}`, cwd: "/p", sessionId: "s" },
      {
        onRelayed: (record) => {
          records.push(record);
          steps.push("relayed");
        },
        onFirstMessage: (text) => titles.push(text),
      },
    );
    live.push(c);
    useChatStore.getState().update(c.key, (prev) => ({
      ...prev,
      phase: "ready",
      model: { ...prev.model, process: "running" },
    }));
    await c.send("Run the tests.", [], FROM);
    const line = written.find((m) => m.type === "user") as {
      uuid: string;
      message: { content: string };
    };
    expect(line.message.content).toBe(`${HEADER}\n\nRun the tests.`);
    expect(records).toEqual([{ id: line.uuid, from: FROM, at: expect.any(Number) }]);
    expect(steps.indexOf("relayed")).toBeLessThan(steps.indexOf("send:user"));
    expect(titles).toEqual(["Run the tests."]);
    await c.send("Thanks");
    expect((written.at(-1) as { message: { content: string } }).message.content).toBe("Thanks");
    expect(records).toHaveLength(1);
  });
});

test("a command another agent sends has its own block, after the line that says who sent it", async () => {
  const records: RelayedMessage[] = [];
  const c = new ChatController(
    { workspaceId: "ws-relay", tabId: `t${++seq}`, cwd: "/p", sessionId: "s" },
    { onRelayed: (record) => records.push(record) },
  );
  live.push(c);
  useChatStore.getState().update(c.key, (prev) => ({
    ...prev,
    phase: "ready",
    model: {
      ...prev.model,
      process: "running",
      slashCommands: [{ name: "goal", description: "" }] as typeof prev.model.slashCommands,
    },
  }));
  await c.send("/goal All tests pass", [], FROM);
  await c.send("/tmp/report.md is ready", [], FROM);
  const sent = written.filter((m) => m.type === "user") as { message: { content: unknown } }[];
  expect(sent.map((m) => m.message.content)).toEqual([
    [
      { type: "text", text: `${HEADER}\n` },
      { type: "text", text: "/goal All tests pass" },
    ],
    `${HEADER}\n\n/tmp/report.md is ready`,
  ]);
  expect(records.map((record) => record.from)).toEqual([FROM, FROM]);
});

test.each([
  ["read", [{ kind: "user", key: "h", text: "First", images: [], state: "taken" }]],
  ["other agents wrote", [{ kind: "received", key: "h", text: "First", from: { kind: "peer" } }]],
  ["known to go on further back", undefined],
] as const)("a conversation %s keeps its title when it goes on after a restart", async (_name, said) => {
  const titles: string[] = [];
  const c = new ChatController(
    { workspaceId: "ws-relay", tabId: `t${++seq}`, cwd: "/p", sessionId: "s" },
    { onFirstMessage: (text) => titles.push(text), onTitle: (title) => titles.push(title) },
  );
  live.push(c);
  useChatStore.getState().update(c.key, (prev) => ({
    ...prev,
    phase: "ready",
    history: { ...prev.model, items: said ? said.map((item) => ({ ...item, images: [] })) : [] },
    model: { ...prev.model, process: "running" },
  }));
  (c as unknown as { earlierHistoryUnknown: boolean }).earlierHistoryUnknown = !said;
  await c.send("Go on", []);
  expect(titles).toEqual([]);
});

describe("a message another agent sends a Codex tab", () => {
  test("is kept by its client id, then with the turn it went into", async () => {
    const records: RelayedMessage[] = [];
    const c = new CodexController(
      { workspaceId: "ws-relay", tabId: `x${++seq}`, cwd: "/p", threadId: "th" },
      { onRelayed: (record) => records.push(record) },
    );
    live.push(c);
    useChatStore.getState().update(c.key, (prev) => ({
      ...prev,
      phase: "ready",
      model: { ...prev.model, process: "running", threadId: "th" } as typeof prev.model,
    }));
    (c as unknown as { ready: Promise<boolean> }).ready = Promise.resolve(true);
    let lineSeq = 100;
    answer = (message) => {
      if (message.method !== "turn/start") return;
      queueMicrotask(() =>
        c.receive({
          seq: ++lineSeq,
          dir: "out",
          message: { id: message.id, result: { turn: { id: "turn-9" } } },
        } as never),
      );
    };
    await c.send("Run the tests.", [], FROM);
    await Bun.sleep(20);
    const start = written.find((m) => m.method === "turn/start") as {
      params: { clientUserMessageId: string; input: { text: string }[] };
    };
    expect(start.params.input[0]?.text).toBe(`${HEADER}\n\nRun the tests.`);
    const id = start.params.clientUserMessageId;
    expect(records).toEqual([
      { id, from: FROM, at: expect.any(Number) },
      { id, from: FROM, at: expect.any(Number), turnId: "turn-9" },
    ]);
  });
});

describe("the senders a tab keeps", () => {
  test("one an id, kept as the conversation goes on in another session or profile", () => {
    const tabs = () => useTabsStore.getState();
    const tab = tabs().createTab("ws-relay-store", {
      type: "claude",
      props: { cwd: "/p", sessionId: "old" },
    });
    tabs().addChatRelayed("ws-relay-store", tab.id, { id: "u1", from: FROM, at: 1 });
    tabs().addChatRelayed("ws-relay-store", tab.id, { id: "u1", from: FROM, at: 1, turnId: "t" });
    tabs().setClaudeTarget("ws-relay-store", tab.id, { fork: { sessionId: "old" } });
    tabs().setChatProfile("ws-relay-store", tab.id, "work");
    tabs().setClaudeSession("ws-relay-store", tab.id, "copy");
    const props = tabs().byWorkspace["ws-relay-store"]?.[tab.id]?.props as {
      relayed?: RelayedMessage[];
    };
    expect(props.relayed).toEqual([{ id: "u1", from: FROM, at: 1, turnId: "t" }]);
  });

  test("keeps what the app sent apart, which older versions' layouts load without", () => {
    const tabs = () => useTabsStore.getState();
    const tab = tabs().createTab("ws-relay-app", { type: "codex", props: { cwd: "/p" } });
    tabs().addChatRelayed("ws-relay-app", tab.id, { id: "c1", from: { kind: "app" }, at: 1 });
    tabs().addChatRelayed("ws-relay-app", tab.id, {
      id: "c1",
      from: { kind: "app" },
      at: 1,
      turnId: "t",
    });
    tabs().setChatProfile("ws-relay-app", tab.id, "work");
    const props = tabs().byWorkspace["ws-relay-app"]?.[tab.id]?.props as {
      relayed?: RelayedMessage[];
      fromApp?: unknown[];
    };
    expect(props.relayed).toBeUndefined();
    expect(props.fromApp).toEqual([{ id: "c1", at: 1, turnId: "t" }]);
  });
});
