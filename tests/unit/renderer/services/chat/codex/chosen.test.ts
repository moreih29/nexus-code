import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import { CODEX_CONFIG_PROFILE_KEY } from "../../../../../../src/renderer/services/chat/codex/config";
import { useAgentProfilesStore } from "../../../../../../src/renderer/state/stores/agent-profiles";
import { ipcErr } from "../../../../../../src/shared/ipc/result";

type Message = Record<string, unknown> & { params?: Record<string, unknown> };
let codex: ((message: Message) => void) | undefined;
let startFails = false;
let rejectTurnWrite = false;
let loseSteer = false;

const realIpc = await import("../../../../../../src/renderer/ipc/client");
mock.module("../../../../../../src/renderer/ipc/client", () => ({
  ...realIpc,
  ipcListen: () => () => {},
  ipcCallResult: (_channel: string, method: string, args: Record<string, unknown>) => {
    if (method === "send") {
      const message = args.message as Message;
      if (rejectTurnWrite && message.method === "turn/start") {
        return Promise.resolve(ipcErr("chat.stdin-write-failed", "broken pipe"));
      }
      if (loseSteer && message.method === "turn/steer") {
        return Promise.resolve(ipcErr("agent.reconnect-unavailable", "connection lost"));
      }
      codex?.(message);
    }
    if (method === "codexStart") {
      return Promise.resolve({
        ok: true,
        value: startFails
          ? { ok: false, reason: "failed", message: "no thread to fork" }
          : { ok: true, pid: 1, attached: false, version: null },
      });
    }
    return Promise.resolve({ ok: true, value: undefined });
  },
}));

const { CodexController, closeCodexTab, codexController } = await import(
  "../../../../../../src/renderer/services/chat/codex/controller"
);
const { useChatStore } = await import("../../../../../../src/renderer/services/chat/store");
const { chatHandlers } = await import("../../../../../../src/renderer/services/cli/chat-actions");
const { useTabsStore } = await import("../../../../../../src/renderer/state/stores/tabs");
const { sendToAgentTab } = await import(
  "../../../../../../src/renderer/services/chat/transport/submission"
);
const { sendToConversation } = await import(
  "../../../../../../src/renderer/services/notes/send-to-conversation"
);
const { chatPanelOf } = await import("../../../../../../src/renderer/services/remote/chat-panel");
const { chatPageOf } = await import("../../../../../../src/renderer/services/remote/chat-page");
type Controller = InstanceType<typeof CodexController>;

let seq = 0;
let lineSeq = 1000;
const live: Controller[] = [];
const sent: Message[] = [];

afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
  startFails = false;
  rejectTurnWrite = false;
  loseSteer = false;
  codex = undefined;
  sent.length = 0;
  jest.useRealTimers();
});

function tab(
  chosen?: { model?: string; effort?: string },
  onChosen?: (pick: unknown) => void,
  configReply?: (
    message: Message,
  ) =>
    | { result?: unknown; error?: unknown }
    | Promise<{ result?: unknown; error?: unknown }>
    | undefined,
  ref?: { workspaceId: string; tabId: string },
) {
  const target = {
    workspaceId: "ws-codex-chosen",
    tabId: `c${++seq}`,
    ...ref,
    cwd: "/p",
    threadId: "t1",
    ...(chosen ? { chosen } : {}),
  };
  const hooks = onChosen ? { onChosen } : {};
  const c = ref ? codexController(target, hooks) : new CodexController(target, hooks);
  live.push(c);
  codex = (message) => {
    sent.push(message);
    if (message.id === undefined) return;
    const result =
      message.method === "thread/resume"
        ? { thread: { id: "t1" }, model: "gpt-5.5", reasoningEffort: "high" }
        : message.method === "thread/start"
          ? { thread: { id: "t2" }, model: "gpt-5.5", reasoningEffort: "high" }
          : message.method === "turn/start"
            ? { turn: { id: "turn-1" } }
            : message.method === "config/read"
              ? { config: {} }
              : {};
    queueMicrotask(async () => {
      if (message.method === "initialize") {
        c.receive({ seq: ++lineSeq, dir: "sys", message: { event: "start", pid: 1 } } as never);
      }
      c.receive({ seq: ++lineSeq, dir: "in", message } as never);
      c.receive({
        seq: ++lineSeq,
        dir: "out",
        message: { id: message.id, ...((await configReply?.(message)) ?? { result }) },
      } as never);
    });
  };
  useChatStore.getState().update(c.key, (prev) => ({ ...prev, phase: "ended" }));
  return c;
}

function shown(c: Controller): { model?: unknown; effort?: unknown } {
  const { model, effort } = c.state.model as Record<string, unknown>;
  return { model, effort };
}

describe("the model and effort picked in a Codex tab", () => {
  test("are told to the tab to keep", async () => {
    const picks: unknown[] = [];
    const c = tab(undefined, (pick) => picks.push(pick));
    await c.setModel("gpt-5.4-mini");
    await c.setEffort("low");
    expect(picks).toEqual([{ model: "gpt-5.4-mini" }, { effort: "low" }]);
    expect(c.inheritedChoice()).toEqual({ model: "gpt-5.4-mini", effort: "low" });
  });

  test("show over the thread's own once its program is back, and go with its next turn", async () => {
    const c = tab({ model: "gpt-5.4-mini", effort: "low" });
    await c.readDefaults();
    await Bun.sleep(40);
    expect(shown(c)).toEqual({ model: "gpt-5.4-mini", effort: "low" });
    await c.send("hi");
    const turn = sent.find((m) => m.method === "turn/start");
    expect(turn?.params).toMatchObject({ threadId: "t1", model: "gpt-5.4-mini", effort: "low" });
  });

  test("a custom model with no reasoning clears the effort inherited from a resumed thread", async () => {
    const profiles = useAgentProfilesStore.getState();
    profiles.hydrate({
      profiles: [
        {
          agent: "codex",
          id: "codex-default",
          name: "",
          dir: "",
          color: "blue",
          connection: {
            method: "custom",
            baseUrl: "http://localhost:8080/v1",
            defaultModel: "gateway-model",
            models: [{ id: "gateway-model" }],
          },
        },
      ],
      rules: [],
      defaults: {},
    });
    try {
      const c = tab({ model: "gpt-5.4-mini", effort: "high" });
      await c.readDefaults();
      await c.send("hi");
      const turn = sent.find((m) => m.method === "turn/start");
      expect(turn?.params?.effort).toBeUndefined();
      expect(turn?.params).toMatchObject({
        collaborationMode: {
          mode: "default",
          settings: { model: "gateway-model", reasoning_effort: null },
        },
      });
    } finally {
      profiles.hydrate(profiles.config);
    }
  });

  test("a custom model sends max effort when its row allows it", async () => {
    const { config, hydrate } = useAgentProfilesStore.getState();
    hydrate({
      ...config,
      profiles: [
        {
          agent: "codex",
          id: "codex-default",
          name: "",
          dir: "",
          color: "blue",
          connection: {
            method: "custom",
            baseUrl: "http://localhost:8080/v1",
            defaultModel: "gateway-model",
            models: [{ id: "gateway-model", reasoning: "max" }],
          },
        },
      ],
    });
    try {
      const c = tab({ model: "gateway-model", effort: "max" });
      await c.readDefaults();
      await c.send("hi");
      expect(sent.find((m) => m.method === "turn/start")?.params).toMatchObject({
        model: "gateway-model",
        effort: "max",
      });
    } finally {
      hydrate(config);
    }
  });

  test("are forgotten once a turn takes them: the thread holds them from then on", async () => {
    const picks: unknown[] = [];
    const c = tab({ model: "gpt-5.4-mini" }, (pick) => picks.push(pick));
    await c.readDefaults();
    await Bun.sleep(40);
    await c.send("hi");
    expect(picks).toEqual([{}]);
    expect(c.inheritedChoice()?.model).toBe("gpt-5.4-mini");
    await Bun.sleep(40);
    await c.send("again");
    const turns = sent.filter((m) => m.method === "turn/start");
    expect(turns[1]?.params?.model).toBeUndefined();
    expect(picks).toEqual([{}]);
  });

  test("leave a tab without a pick on the thread's", async () => {
    const c = tab();
    await c.readDefaults();
    await Bun.sleep(40);
    expect(shown(c)).toEqual({ model: "gpt-5.5", effort: "high" });
    await c.send("hi");
    const turn = sent.find((m) => m.method === "turn/start");
    expect(turn?.params?.model).toBeUndefined();
    expect(turn?.params?.effort).toBeUndefined();
  });
});

describe("the pick a Codex tab keeps", () => {
  test("goes on with its thread until a turn takes it, and not to another profile", () => {
    const tabs = () => useTabsStore.getState();
    const t = tabs().createTab("ws-codex-chosen-store", { type: "codex", props: { cwd: "/p" } });
    const props = () => tabs().byWorkspace["ws-codex-chosen-store"]?.[t.id]?.props;
    tabs().setChatChosen("ws-codex-chosen-store", t.id, { model: "gpt-5.4-mini" });
    tabs().setChatChosen("ws-codex-chosen-store", t.id, { effort: "low" });
    tabs().setCodexThread("ws-codex-chosen-store", t.id, "t1");
    expect(props()).toEqual({
      cwd: "/p",
      threadId: "t1",
      chosen: { model: "gpt-5.4-mini", effort: "low" },
    });
    tabs().setChatChosen("ws-codex-chosen-store", t.id, {});
    expect(props()).toEqual({ cwd: "/p", threadId: "t1" });
    tabs().setChatChosen("ws-codex-chosen-store", t.id, { effort: "low" });
    tabs().setChatProfile("ws-codex-chosen-store", t.id, "work");
    expect(props()).toEqual({ cwd: "/p", profileId: "work" });
  });
});

describe("delivering a Codex queue entry", () => {
  test("reports failed stdin to the composer and keeps a failed queued attachment", async () => {
    const c = tab();
    await c.prepareSend();
    rejectTurnWrite = true;
    const image = { mediaType: "image/png", data: "aW1hZ2U=" };
    await expect(c.send("direct prompt", [image])).rejects.toMatchObject({
      kind: "chat.stdin-write-failed",
    });
    expect(c.model.running).toBe(false);
    expect(c.model.items).toEqual([]);

    c.enqueue("queued prompt", [image]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(c.state.queue).toMatchObject([
      { status: "failed", text: "queued prompt", images: [image] },
    ]);
  });

  function line(c: Controller, message: Message, dir: "in" | "out" = "out") {
    c.receive({ seq: ++lineSeq, dir, message } as never);
    c.flushNow();
  }

  function item(
    c: Controller,
    type: string,
    id: string,
    phase: "started" | "completed" = "completed",
    threadId = "t1",
  ) {
    line(c, {
      method: `item/${phase}`,
      params: { threadId, turnId: "turn-1", item: { id, type } },
    });
  }

  function end(c: Controller, status = "completed") {
    line(c, {
      method: "turn/completed",
      params: { threadId: "t1", turn: { id: "turn-1", status } },
    });
  }

  function delivered() {
    return sent.flatMap(({ method, params }) => {
      if (method !== "turn/start" && method !== "turn/steer") return [];
      const [input] = params?.input as { text: string }[];
      return [{ method, text: input?.text, expectedTurnId: params?.expectedTurnId }];
    });
  }

  async function running(c: Controller) {
    await c.sendWithTiming("begin", [], "next", undefined, undefined, "first-id");
    sent.length = 0;
  }

  test("a quick Codex interrupt waits for the in-flight start to identify its turn", async () => {
    const requested = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<{ result: unknown }>();
    const c = tab(undefined, undefined, (message) => {
      if (message.method !== "turn/start") return undefined;
      requested.resolve();
      return reply.promise;
    });
    const starting = c.sendWithTiming("work", [], "next", undefined, undefined, "work");
    await requested.promise;
    const stopped = c.interrupt();
    expect(sent.some((message) => message.method === "turn/interrupt")).toBe(false);
    reply.resolve({ result: { turn: { id: "late-turn" } } });
    await Promise.all([starting, stopped]);
    expect(sent.find((message) => message.method === "turn/interrupt")?.params).toMatchObject({
      threadId: "t1",
      turnId: "late-turn",
    });
  });

  test("a Codex interrupt timeout restores the running turn's controls", async () => {
    const requested = Promise.withResolvers<void>();
    const c = tab(undefined, undefined, (message) => {
      if (message.method !== "turn/interrupt") return undefined;
      requested.resolve();
      return new Promise(() => {});
    });
    await running(c);
    jest.useFakeTimers();
    const attempted = c.interrupt().then(
      () => undefined,
      (error: unknown) => error,
    );
    await requested.promise;
    c.flushNow();
    expect(c.model.interrupting).toBe(true);
    jest.advanceTimersByTime(30_000);
    expect(await attempted).toBeInstanceOf(Error);
    expect(c.model.interrupting).toBe(false);
    expect(c.model.running).toBe(true);
  });

  test("a local steer with an unknown outcome is never requeued", async () => {
    const c = tab();
    await running(c);
    loseSteer = true;
    await expect(c.sendNow("could already be accepted")).rejects.toMatchObject({
      kind: "agent.reconnect-unavailable",
    });
    expect(c.state.queue).toEqual([]);
    expect(delivered()).toEqual([]);
  });

  test("an unconfirmed composer steer can be recovered and is never dispatched again", async () => {
    const c = tab();
    await running(c);
    loseSteer = true;
    await c.submitLocal("could already be accepted", [], true);
    expect(c.state.queue).toMatchObject([
      { text: "could already be accepted", status: "unconfirmed" },
    ]);
    loseSteer = false;
    end(c);
    await Bun.sleep(0);
    expect(delivered()).toEqual([]);
    expect(c.removeQueued(c.state.queue[0].id)?.text).toBe("could already be accepted");
  });

  test("a refused composer turn returns the failure for draft recovery", async () => {
    const c = tab(undefined, undefined, (message) =>
      message.method === "turn/start"
        ? { error: { code: -32602, message: "turn refused" } }
        : undefined,
    );
    await expect(c.submitLocal("draft", [], false)).rejects.toThrow("turn refused");
    expect(c.state.queue).toEqual([]);
  });

  test("a refused local steer keeps its submission ID when explicitly deferred", async () => {
    const c = tab(undefined, undefined, (message) =>
      message.method === "turn/steer"
        ? { error: { code: -32600, message: "NonSteerableTurn" } }
        : undefined,
    );
    await running(c);
    await c.sendNow("for the next turn");
    const refused = sent.find((message) => message.method === "turn/steer");
    end(c);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const next = sent.find((message) => message.method === "turn/start");
    expect(typeof refused?.params?.clientUserMessageId).toBe("string");
    expect(next?.params?.clientUserMessageId).toBe(refused?.params?.clientUserMessageId);
  });

  test("a rejected turn keeps its selections until another turn accepts them", async () => {
    let refused = true;
    const c = tab({ model: "picked", effort: "low" }, undefined, (message) =>
      message.method === "turn/start" && refused
        ? { error: { code: -32600, message: "turn refused" } }
        : undefined,
    );
    await c.setPermissionMode("readOnly");
    await expect(c.sendWithTiming("first", [], "next", undefined, undefined, "a")).rejects.toThrow(
      "turn refused",
    );
    refused = false;
    await c.sendWithTiming("second", [], "next", undefined, undefined, "b");
    const starts = sent.filter((message) => message.method === "turn/start");
    expect(starts[1]?.params).toMatchObject({
      model: "picked",
      effort: "low",
      sandboxPolicy: { type: "readOnly" },
    });
  });

  test("steers in order on a tool completion in the current turn, using the edited text", async () => {
    const c = tab();
    await running(c);
    item(c, "webSearch", "earlier");
    await c.send("first");
    await c.send("second");
    await c.send("cancelled");
    const [first, , cancelled] = c.state.queue;
    c.editQueued(first.id, "edited");
    c.removeQueued(cancelled.id);
    item(c, "dynamicToolCall", "child", "completed", "child-thread");
    item(c, "agentMessage", "text");
    item(c, "commandExecution", "shell", "started");
    expect(delivered()).toEqual([]);

    item(c, "commandExecution", "shell");
    await Bun.sleep(0);
    expect(delivered()).toEqual([
      { method: "turn/steer", text: "edited", expectedTurnId: "turn-1" },
      { method: "turn/steer", text: "second", expectedTurnId: "turn-1" },
    ]);
    expect(c.state.queue).toEqual([]);
  });

  test("an approval, its answer, and a declined tool leave the message held", async () => {
    const c = tab();
    await running(c);
    item(c, "commandExecution", "shell", "started");
    line(c, {
      id: 10,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "t1", turnId: "turn-1", itemId: "shell" },
    });
    await c.send("held");
    item(c, "mcpToolCall", "other-tool");
    expect(c.model.permissions).toHaveLength(1);
    expect(delivered()).toEqual([]);

    line(c, { id: 10, result: { decision: "decline" } }, "in");
    item(c, "commandExecution", "shell");
    expect(c.model.permissions).toEqual([]);
    expect(delivered()).toEqual([]);
    expect(c.state.queue.map(({ text }) => text)).toEqual(["held"]);

    item(c, "webSearch", "search");
    await Bun.sleep(0);
    expect(delivered()).toEqual([{ method: "turn/steer", text: "held", expectedTurnId: "turn-1" }]);
  });

  test.each([
    "completed",
    "interrupted",
  ])("starts the next turn when a tool never completed (%s)", async (status) => {
    const c = tab();
    await running(c);
    await c.send("next");
    if (status === "interrupted") await c.interrupt();
    end(c, status);
    await Bun.sleep(0);
    expect(delivered()).toEqual([
      { method: "turn/start", text: "next", expectedTurnId: undefined },
    ]);
  });

  test("a rejected steer waits for the turn's end without letting later messages overtake it", async () => {
    const c = tab(undefined, undefined, ({ method }) =>
      method === "turn/steer"
        ? { error: { code: -32602, message: "NonSteerableTurn" } }
        : undefined,
    );
    await running(c);
    await c.send("first");
    await c.send("second");
    item(c, "mcpToolCall", "call");
    await Bun.sleep(0);
    expect(c.state.queue[0]).toMatchObject({ text: "first" });
    expect(c.state.queue[0].afterTool).toBeUndefined();
    item(c, "webSearch", "search");
    await Bun.sleep(0);
    expect(delivered()).toEqual([
      { method: "turn/steer", text: "first", expectedTurnId: "turn-1" },
    ]);
    end(c);
    await Bun.sleep(0);
    expect(delivered().at(-1)).toMatchObject({ method: "turn/start", text: "first" });
    expect(c.state.queue.map(({ text }) => text)).toEqual(["second"]);
  });

  test("now steers without a tool and after-turn messages ignore tool completions", async () => {
    const c = tab();
    await running(c);
    c.enqueue("after");
    await c.sendNow("now");
    item(c, "fileChange", "patch");
    expect(delivered()).toEqual([{ method: "turn/steer", text: "now", expectedTurnId: "turn-1" }]);
    end(c);
    await Bun.sleep(0);
    expect(delivered().at(-1)).toMatchObject({ method: "turn/start", text: "after" });
  });

  test.each([
    false,
    true,
  ])("sending a note through Codex steer queues only when refused (%s)", async (refused) => {
    const workspaceId = crypto.randomUUID();
    const { id: tabId } = useTabsStore.getState().createTab(workspaceId, {
      type: "codex",
      props: { cwd: "/p", threadId: "t1" },
    });
    const c = tab(
      undefined,
      undefined,
      ({ method }) =>
        refused && method === "turn/steer"
          ? { error: { code: -32602, message: "NonSteerableTurn" } }
          : undefined,
      { workspaceId, tabId },
    );
    const text = "Read the note again\n\n`nexus note read n1234567`";
    try {
      await running(c);
      expect(await sendToConversation(workspaceId, tabId, text)).toBe(refused);
      expect(delivered()).toEqual([{ method: "turn/steer", text, expectedTurnId: "turn-1" }]);
      expect(c.state.queue.map(({ text }) => text)).toEqual(refused ? [text] : []);
      if (refused) {
        end(c);
        await Bun.sleep(0);
        expect(delivered().at(-1)).toMatchObject({ method: "turn/start", text });
      }
    } finally {
      useTabsStore.getState().closeAllForWorkspace(workspaceId);
    }
  });

  test("an immediate follow-up during turn/start waits for that turn's id", async () => {
    let accept!: (reply: { result: { turn: { id: string } } }) => void;
    const starting = new Promise<{ result: { turn: { id: string } } }>((resolve) => {
      accept = resolve;
    });
    const c = tab(undefined, undefined, ({ method }) =>
      method === "turn/start" ? starting : undefined,
    );
    await c.send("begin");
    await c.send("after tool");
    const immediate = c.sendNow("now");
    await Bun.sleep(0);
    expect(delivered()).toEqual([
      { method: "turn/start", text: "begin", expectedTurnId: undefined },
    ]);
    accept({ result: { turn: { id: "turn-1" } } });
    await immediate;
    expect(delivered().at(-1)).toMatchObject({
      method: "turn/steer",
      text: "now",
      expectedTurnId: "turn-1",
    });
    expect(c.state.queue.map(({ text }) => text)).toEqual(["after tool"]);
  });

  test("a remote submission keeps its nonce and id from the held panel to the conversation", async () => {
    const workspaceId = "ws-codex-send-peer";
    const { id: tabId } = useTabsStore.getState().createTab(workspaceId, {
      type: "codex",
      props: { cwd: "/p", threadId: "t1" },
    });
    const c = tab(undefined, undefined, undefined, { workspaceId, tabId });
    await running(c);
    const submission = { clientNonce: crypto.randomUUID(), clientDeviceId: "phone" };
    const { heldId } = await sendToAgentTab(
      workspaceId,
      tabId,
      { agent: "codex", controller: c },
      "peer",
      undefined,
      [],
      "next",
      "phone",
      submission,
    );
    const source = () => ({ agent: "codex" as const, title: "Codex", chat: c.state });
    expect(heldId).toBeString();
    expect(chatPanelOf(source()).held).toEqual([
      { id: heldId as string, text: "peer", ...submission },
    ]);
    expect(c.state.queue[0].device).toBe("phone");

    item(c, "dynamicToolCall", "call");
    await Bun.sleep(0);
    c.flushNow();
    expect(chatPanelOf(source()).held).toBeUndefined();
    expect(chatPageOf(source()).items).toContainEqual(
      expect.objectContaining({
        key: `u-peer-${heldId}`,
        text: "peer",
        ...submission,
      }),
    );
  });

  test("keeps a rejected prompt and its image recoverable without retrying it", async () => {
    let rejectDelivery!: (reply: { error: { code: number; message: string } }) => void;
    const delivery = new Promise<{ error: { code: number; message: string } }>((resolve) => {
      rejectDelivery = resolve;
    });
    const c = tab(undefined, undefined, ({ method, params }) =>
      method === "turn/start" && params?.clientUserMessageId === "peer-queued-id"
        ? delivery
        : undefined,
    );
    await c.sendWithTiming("first turn", [], "next", undefined, undefined, "first-id");
    const images = [{ mediaType: "image/png", data: "image bytes" }];
    expect(c.enqueue("recover me", images, undefined, "phone", "queued-id")).toBe("queued-id");

    c.receive({
      seq: ++lineSeq,
      dir: "out",
      message: {
        method: "turn/completed",
        params: { threadId: "t1", turn: { id: "turn-1", status: "completed" } },
      },
    } as never);
    c.flushNow();
    expect(c.state.queue).toMatchObject([{ id: "queued-id", status: "sending" }]);
    expect(c.removeQueued("queued-id")).toBeUndefined();
    expect(c.editQueued("queued-id", "changed")).toBe(false);
    rejectDelivery({ error: { code: -32602, message: "message rejected" } });
    await Bun.sleep(25);

    expect(c.state.queue).toMatchObject([
      {
        id: "queued-id",
        status: "failed",
        error: "message rejected",
        text: "recover me",
        images,
      },
    ]);
    expect(
      sent.filter(({ params }) => params?.clientUserMessageId === "peer-queued-id"),
    ).toHaveLength(1);
    expect(c.removeQueued("queued-id")).toMatchObject({ text: "recover me", images });
    expect(c.state.queue).toEqual([]);
  });
});

describe("saving Codex defaults", () => {
  function configFixture(failedWrite?: "okOverridden" | "conflict") {
    const config: Record<string, unknown> = {
      model: "gpt-5.5",
      model_reasoning_effort: "high",
      approval_policy: "on-request",
      sandbox_mode: "read-only",
      service_tier: null,
      web_search: "cached",
      model_auto_compact_token_limit: null,
      model_context_window: null,
    };
    let version = "before";
    const reply = ({ method, params }: Message) => {
      switch (method) {
        case "model/list":
          return {
            result: {
              data: [
                { model: "gpt-5.5", supportedReasoningEfforts: [{ reasoningEffort: "high" }] },
                { model: "gpt-a", supportedReasoningEfforts: [{ reasoningEffort: "low" }] },
              ],
            },
          };
        case "config/read":
          return {
            result: {
              config: { ...config },
              layers: [{ name: { type: "user", file: "/codex/config.toml" }, version }],
            },
          };
        case "configRequirements/read":
          return {
            result: { requirements: { allowedApprovalPolicies: ["on-request", "never"] } },
          };
        case "config/batchWrite":
          if (failedWrite === "okOverridden") return { result: { status: "okOverridden" } };
          if (failedWrite === "conflict")
            return { error: { code: -32600, message: "Configuration was modified" } };
          expect(params?.expectedVersion).toBe(version);
          expect(params?.filePath).toBe("/codex/config.toml");
          for (const { keyPath, value } of params?.edits as {
            keyPath: string;
            value: string | number | null;
          }[]) {
            config[keyPath] = value;
          }
          version = `${version}+`;
          return { result: { status: "ok", version } };
        default:
          return undefined;
      }
    };
    return { reply };
  }

  test("writes the profile in one batch, and only model and effort go with this tab's next turn", async () => {
    const c = tab(undefined, undefined, configFixture().reply);
    const before = await c.readDefaults();
    expect(before.keys.find(({ key }) => key === "sandbox_mode")?.value).toBe("read-only");
    await c.saveDefaults({
      changes: {
        model: "gpt-a",
        approval_policy: "never",
        sandbox_mode: "workspace-write",
        web_search: "disabled",
      },
      effort: "low",
    });
    const writes = sent.filter((m) => m.method === "config/batchWrite");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.params?.reloadUserConfig).toBeUndefined();
    expect(shown(c)).toEqual({ model: "gpt-a", effort: "low" });
    const after = await c.readDefaults();
    expect(after.keys.find(({ key }) => key === "sandbox_mode")?.value).toBe("workspace-write");
    await c.send("next turn");
    const turn = sent.find((m) => m.method === "turn/start");
    expect(turn?.params).toMatchObject({ model: "gpt-a", effort: "low" });
    expect(turn?.params?.sandboxPolicy).toBeUndefined();
    expect(turn?.params?.approvalPolicy).toBeUndefined();
    expect(sent.some((m) => m.method === "thread/settings/update")).toBe(false);
  });

  test("applies compact settings to this tab now, and new-conversation defaults afterwards", async () => {
    const c = tab(undefined, undefined, configFixture().reply);
    await c.saveDefaults({
      changes: { model_context_window: "200000", sandbox_mode: "workspace-write" },
    });
    const writes = sent.filter((m) => m.method === "config/batchWrite");
    expect(writes.map((m) => [m.params?.edits, m.params?.reloadUserConfig])).toEqual([
      [[{ keyPath: "model_context_window", value: 200000, mergeStrategy: "replace" }], true],
      [
        [{ keyPath: "sandbox_mode", value: "workspace-write", mergeStrategy: "replace" }],
        undefined,
      ],
    ]);
    expect(writes.map((m) => m.params?.expectedVersion)).toEqual(["before", "before+"]);
  });

  test.each([
    "okOverridden",
    "conflict",
  ] as const)("leaves tab picks alone when a write reports %s", async (status) => {
    const c = tab(undefined, undefined, configFixture(status).reply);
    await expect(c.saveDefaults({ changes: { model: "gpt-a" } })).rejects.toThrow(
      status === "conflict" ? "Configuration was modified" : "overrides a saved value",
    );
    expect(c.inheritedChoice()?.model).not.toBe("gpt-a");
  });

  test("reads and saves model settings when an old Codex lacks configRequirements/read", async () => {
    const { reply } = configFixture();
    const c = tab(undefined, undefined, (message) =>
      message.method === "configRequirements/read"
        ? {
            error: {
              code: -32600,
              message: "Invalid request: unknown variant `configRequirements/read`",
            },
          }
        : reply(message),
    );
    const defaults = await c.readDefaults();
    expect(defaults.keys.find(({ key }) => key === "web_search")?.options).toEqual([]);
    await c.saveDefaults({ changes: { model: "gpt-a" }, effort: "low" });
    expect(c.inheritedChoice()).toEqual({ model: "gpt-a", effort: "low" });
  });

  test("refuses a desktop or mobile save bound to the profile read before a move", async () => {
    const workspaceId = "ws-codex-stale-config";
    const t = useTabsStore
      .getState()
      .createTab(workspaceId, { type: "codex", props: { cwd: "/p" } });
    const ref = { workspaceId, tabId: t.id };
    const c = tab(undefined, undefined, configFixture().reply, ref);
    try {
      const request = chatHandlers["chat.config"];
      const { config } = await request(ref);
      const origin = config?.keys.find(({ key }) => key === CODEX_CONFIG_PROFILE_KEY)?.value;
      expect(origin).toBe("codex-default");
      await c.switchProfile("work");
      const stale = {
        changes: { [CODEX_CONFIG_PROFILE_KEY]: String(origin), web_search: "disabled" },
      };
      await expect(request({ ...ref, set: stale })).rejects.toThrow("The Codex profile changed");
      await expect(c.saveDefaults(stale)).rejects.toThrow("The Codex profile changed");
      expect(sent.some((m) => m.method === "config/batchWrite")).toBe(false);

      const { config: current } = await request(ref);
      expect(current?.keys.find(({ key }) => key === CODEX_CONFIG_PROFILE_KEY)?.value).toBe("work");
      await request({
        ...ref,
        set: { changes: { [CODEX_CONFIG_PROFILE_KEY]: "work", web_search: "disabled" } },
      });
      const write = sent.find((m) => m.method === "config/batchWrite");
      expect(write?.params?.edits).toEqual([
        { keyPath: "web_search", value: "disabled", mergeStrategy: "replace" },
      ]);
    } finally {
      closeCodexTab(workspaceId, t.id);
    }
  });

  test("saves and clears the threshold through the peer/mobile host handler", async () => {
    const workspaceId = "ws-codex-peer-compact-config";
    const t = useTabsStore
      .getState()
      .createTab(workspaceId, { type: "codex", props: { cwd: "/p" } });
    const ref = { workspaceId, tabId: t.id };
    tab(undefined, undefined, configFixture().reply, ref);
    try {
      const request = chatHandlers["chat.config"];
      const readThreshold = async () => {
        const { config } = await request(ref);
        return config?.keys.find(({ key }) => key === "model_auto_compact_token_limit");
      };
      const saveThreshold = (value: string) =>
        request({
          ...ref,
          set: {
            changes: {
              [CODEX_CONFIG_PROFILE_KEY]: "codex-default",
              model_auto_compact_token_limit: value,
            },
          },
        });
      expect((await readThreshold())?.value).toBeUndefined();
      await saveThreshold("400000");
      expect((await readThreshold())?.value).toBe("400000");
      await saveThreshold("");
      expect((await readThreshold())?.value).toBeUndefined();
      expect(
        sent.filter((m) => m.method === "config/batchWrite").map((m) => m.params?.edits),
      ).toEqual([
        [{ keyPath: "model_auto_compact_token_limit", value: 400000, mergeStrategy: "replace" }],
        [{ keyPath: "model_auto_compact_token_limit", value: null, mergeStrategy: "replace" }],
      ]);
      expect(
        sent.filter((m) => m.method === "config/batchWrite").map((m) => m.params?.reloadUserConfig),
      ).toEqual([true, true]);
    } finally {
      closeCodexTab(workspaceId, t.id);
    }
  });

  test("the peer/mobile host handler refuses direct unsafe inputs before writing", async () => {
    const workspaceId = "ws-codex-config-remote";
    const t = useTabsStore
      .getState()
      .createTab(workspaceId, { type: "codex", props: { cwd: "/p" } });
    const ref = { workspaceId, tabId: t.id };
    tab(undefined, undefined, configFixture().reply, ref);
    try {
      const request = chatHandlers["chat.config"];
      const { config } = await request(ref);
      expect(config?.keys.find(({ key }) => key === "sandbox_mode")?.options).toEqual([
        "read-only",
        "workspace-write",
      ]);
      for (const changes of [
        { sandbox_mode: "danger-full-access", web_search: "disabled" },
        { approval_policy: "never" },
        { filePath: "/some/other/config.toml" },
      ]) {
        await expect(request({ ...ref, set: { changes } })).rejects.toThrow();
      }
      expect(sent.some((m) => m.method === "config/batchWrite")).toBe(false);
      await expect(
        request({ ...ref, set: { changes: { web_search: "disabled" } } }),
      ).resolves.toEqual({});
      const { config: saved } = await request(ref);
      expect(saved?.keys.find(({ key }) => key === "web_search")?.value).toBe("disabled");
    } finally {
      closeCodexTab(workspaceId, t.id);
    }
  });
});

describe("Codex collaboration modes", () => {
  const presets = {
    data: [
      { mode: "plan", reasoning_effort: "medium" },
      { mode: "default", reasoning_effort: null },
    ],
  };
  function collaborationServer(message: Message, includeInstructions = true) {
    if (message.method === "collaborationMode/list") return { result: presets };
    if (message.method === "config/read")
      return {
        result: {
          config: {
            plan_mode_reasoning_effort: "xhigh",
            include_collaboration_mode_instructions: includeInstructions,
            developer_instructions: "Keep the profile's developer instructions",
          },
        },
      };
    if (message.method === "thread/resume")
      return {
        result: {
          thread: { id: "t1" },
          model: "gpt-5.5",
          reasoningEffort: "high",
          sandbox: { type: "readOnly" },
          collaborationMode: {
            mode: "default",
            settings: {
              model: "gpt-5.5",
              reasoning_effort: "high",
              developer_instructions: "Existing Default instructions",
            },
          },
        },
      };
    return undefined;
  }

  test("Plan and Default preserve permission and restore configured collaboration behavior", async () => {
    const c = tab(undefined, undefined, collaborationServer);
    await c.setCollaborationMode("plan");
    expect(c.model.collaborationMode).toBe("plan");
    expect(c.model.effort).toBe("xhigh");
    expect(c.model.permissionMode).toBe("readOnly");
    await c.setCollaborationMode("default");
    expect(c.model.collaborationMode).toBe("default");
    expect(c.model.effort).toBe("high");
    expect(c.model.permissionMode).toBe("readOnly");
    const updates = sent.filter((message) => message.method === "thread/settings/update");
    expect(updates.map(({ params }) => params)).toEqual([
      {
        threadId: "t1",
        collaborationMode: {
          mode: "plan",
          settings: { model: "gpt-5.5", reasoning_effort: "xhigh", developer_instructions: null },
        },
      },
      {
        threadId: "t1",
        collaborationMode: {
          mode: "default",
          settings: {
            model: "gpt-5.5",
            reasoning_effort: "high",
            developer_instructions: "Existing Default instructions",
          },
        },
      },
    ]);
    expect(sent.some((message) => message.method === "turn/start")).toBe(false);
  });

  test("host advertises and runs mode commands over the existing peer/mobile handlers", async () => {
    const workspaceId = "ws-codex-collaboration-remote";
    const t = useTabsStore
      .getState()
      .createTab(workspaceId, { type: "codex", props: { cwd: "/p" } });
    const ref = { workspaceId, tabId: t.id };
    const c = tab(undefined, undefined, (message) => collaborationServer(message, false), ref);
    try {
      await c.prepareSend();
      const { commands } = await chatHandlers["chat.commands"](ref);
      for (const name of ["plan", "default"]) {
        expect(commands.find((command) => command.name === name)).toMatchObject({
          runs: "command",
        });
        const result = await chatHandlers["chat.command"]({ ...ref, name });
        expect(result).toMatchObject({ message: expect.any(String), card: false });
        expect(c.model.collaborationMode).toBe(name);
      }
      const updates = sent.filter((message) => message.method === "thread/settings/update");
      expect(updates).toHaveLength(2);
      for (const update of updates) {
        expect(update.params?.collaborationMode).toMatchObject({
          settings: { developer_instructions: "" },
        });
      }
    } finally {
      closeCodexTab(workspaceId, t.id);
    }
  });

  test("a fork that does not start leaves no tab behind and tells the device that asked", async () => {
    const workspaceId = "ws-codex-fork-fails";
    const t = useTabsStore
      .getState()
      .createTab(workspaceId, { type: "codex", props: { cwd: "/p" } });
    const ref = { workspaceId, tabId: t.id };
    const c = tab(undefined, undefined, (message) => collaborationServer(message, false), ref);
    const tabsOf = () => Object.keys(useTabsStore.getState().byWorkspace[workspaceId] ?? {});
    try {
      await c.prepareSend();
      c.forkPoint = () => ({ threadId: "t1" });
      startFails = true;
      await expect(chatHandlers["chat.fork"](ref)).rejects.toThrow("Codex is not running");
      expect(tabsOf()).toEqual([t.id]);
    } finally {
      closeCodexTab(workspaceId, t.id);
    }
  });

  test("a send issued while Plan is switching waits for the app-server acknowledgement", async () => {
    const updating = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<{ result: unknown }>();
    const c = tab(undefined, undefined, (message) => {
      if (message.method !== "thread/settings/update") return collaborationServer(message);
      updating.resolve();
      return finish.promise;
    });
    await c.prepareSend();
    const mode = c.setCollaborationMode("plan");
    await updating.promise;
    const send = c.send("plan this");
    await Bun.sleep(5);
    const wentBeforeAck = sent.some((message) => message.method === "turn/start");
    finish.resolve({ result: {} });
    await Promise.all([mode, send]);
    expect(wentBeforeAck).toBe(false);
    expect(sent.some((message) => message.method === "turn/start")).toBe(true);
    expect(c.model.collaborationMode).toBe("plan");
  });

  test("an unsupported older host neither switches settings nor sends a prompt", async () => {
    const c = tab(undefined, undefined, (message) =>
      message.method === "collaborationMode/list"
        ? { error: { code: -32601, message: "Method not found" } }
        : undefined,
    );
    await expect(c.setCollaborationMode("plan")).rejects.toThrow("does not offer Plan and Default");
    expect(
      sent.some((message) =>
        ["thread/settings/update", "turn/start"].includes(String(message.method)),
      ),
    ).toBe(false);
    expect(c.model.collaborationMode).toBe("default");
  });
});

test("CLI mode changes refuse a stale approval baseline at application", async () => {
  const workspaceId = "ws-codex-mode-approval";
  const tabRecord = useTabsStore
    .getState()
    .createTab(workspaceId, { type: "codex", props: { cwd: "/p" } });
  const ref = { workspaceId, tabId: tabRecord.id };
  const c = tab(undefined, undefined, undefined, ref);
  try {
    await c.prepareSend();
    useChatStore.getState().update(c.key, (state) => ({
      ...state,
      model: {
        ...state.model,
        process: "running",
        model: "gpt-5.5",
        init: { commands: [], models: [], remoteControl: false },
      },
    }));
    await c.setPermissionMode("auto");
    const { mode } = await chatHandlers["chat.settings"]({ ...ref, settings: {} });
    await c.setPermissionMode("readOnly");
    await expect(
      chatHandlers["chat.settings"]({
        ...ref,
        settings: { mode: "auto" },
        expectedMode: mode,
      }),
    ).rejects.toThrow("permission mode changed");
    expect(c.model.permissionMode).toBe("readOnly");
  } finally {
    closeCodexTab(workspaceId, tabRecord.id);
  }
});

test.each([
  "AskUserQuestion",
  "ExitPlanMode",
])("chat answer protects the user's %s request", async (toolName) => {
  const workspaceId = "ws-codex-agent-only-answer";
  const tabRecord = useTabsStore
    .getState()
    .createTab(workspaceId, { type: "codex", props: { cwd: "/p" } });
  const ref = { workspaceId, tabId: tabRecord.id };
  const c = tab(undefined, undefined, undefined, ref);
  try {
    await c.prepareSend();
    useChatStore.getState().update(c.key, (state) => ({
      ...state,
      model: {
        ...state.model,
        permissions: [{ requestId: "user", toolName, input: {}, suggestions: [] }],
      },
    }));
    await expect(
      chatHandlers["chat.answer"]({
        ...ref,
        byAgent: true,
        decision: "allow",
        expect: "user",
      }),
    ).rejects.toThrow("for the user to answer");
  } finally {
    closeCodexTab(workspaceId, tabRecord.id);
  }
});

test.each([
  false,
  true,
])("denying extra permissions stops only the requesting Codex turn (ended: %s)", async (ended) => {
  const c = tab();
  await c.sendWithTiming("Prompt", [], "next", undefined, undefined, "prompt");
  const notify = (message: Message) => c.receive({ seq: ++lineSeq, dir: "out", message });
  const params = {
    threadId: "t1",
    turnId: "turn-1",
    permissions: { network: { enabled: true } },
  };
  notify({ id: 73, method: "item/permissions/requestApproval", params });
  c.flushNow();

  const permission = c.model.permissions[0];
  expect(permission?.toolName).toBe("Permissions");
  const answer = c.answerPermission(permission, { kind: "deny-stop" });
  if (ended) {
    notify({
      method: "turn/completed",
      params: { threadId: "t1", turn: { id: "turn-1", status: "completed" } },
    });
    notify({
      method: "turn/started",
      params: { threadId: "t1", turn: { id: "turn-2" } },
    });
  }
  await answer;

  expect(sent.find(({ id }) => id === 73)).toEqual({
    id: 73,
    result: { permissions: {}, scope: "turn" },
  });
  expect(
    sent.filter(({ method }) => method === "turn/interrupt").map(({ params }) => params),
  ).toEqual(ended ? [] : [{ threadId: "t1", turnId: "turn-1" }]);
});

test("a late Codex refusal makes a direct desktop prompt and its image recoverable", async () => {
  const refusal = Promise.withResolvers<{ error: { code: number; message: string } }>();
  const c = tab(undefined, undefined, ({ method }) =>
    method === "turn/start" ? refusal.promise : undefined,
  );
  const images = [{ mediaType: "image/png", data: "AA==" }];
  await c.send("Recover this prompt", images);
  expect(c.model.items).toContainEqual(
    expect.objectContaining({ kind: "user", text: "Recover this prompt", state: "sent" }),
  );

  refusal.resolve({ error: { code: -32602, message: "model not supported" } });
  await new Promise<void>((resolve) => setImmediate(resolve));

  expect(c.model.items.some((item) => item.kind === "user")).toBe(false);
  expect(c.model.items).toContainEqual(
    expect.objectContaining({ kind: "notice", code: "error", detail: "model not supported" }),
  );
  expect(c.state.queue).toMatchObject([
    { status: "failed", error: "model not supported", text: "Recover this prompt", images },
  ]);
  expect(c.removeQueued(c.state.queue[0].id)).toMatchObject({
    text: "Recover this prompt",
    images,
  });
  expect(sent.filter(({ method }) => method === "turn/start")).toHaveLength(1);
});
