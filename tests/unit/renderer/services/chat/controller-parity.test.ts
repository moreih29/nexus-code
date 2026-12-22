import { afterEach, describe, expect, mock, test } from "bun:test";

type Message = Record<string, unknown>;
type Agent = "claude" | "codex";

const realIpc = await import("../../../../../src/renderer/ipc/client");
let startFailure: string | undefined;
let refused = new Set<string>();
let gone = false;
let duringReplay: (() => void) | undefined;

mock.module("../../../../../src/renderer/ipc/client", () => ({
  ...realIpc,
  ipcListen: () => () => {},
  ipcCallResult: async (_channel: string, method: string, args: Message) => {
    await Promise.resolve();
    const tab = tabs.get(`${args.workspaceId}:${args.tabId}`);
    if (method === "start" || method === "codexStart") {
      if (startFailure)
        return { ok: true, value: { ok: false, reason: "failed", message: startFailure } };
      tab?.line("sys", { event: "start" });
      return { ok: true, value: { ok: true, pid: 1, attached: false, version: null } };
    }
    if (method === "stop") tab?.line("sys", { event: "exit", code: 0 });
    if (method === "send") tab?.program(args.message as Message);
    if (method === "replay") {
      duringReplay?.();
      const found = tab?.opened === true && !gone;
      return { ok: true, value: { found, running: found, truncated: false, lastSeq: 0 } };
    }
    if (method === "transcriptPage" || method === "sessionFile")
      return { ok: true, value: { found: false } };
    return { ok: true, value: undefined };
  },
}));

const { ChatController } = await import(
  "../../../../../src/renderer/services/chat/claude/controller"
);
const { CodexController } = await import(
  "../../../../../src/renderer/services/chat/codex/controller"
);

let count = 0;

class Tab {
  readonly written: string[] = [];
  readonly told: string[] = [];
  readonly controller;
  opened = false;
  private seq = 0;
  private turn = 0;

  constructor(readonly agent: Agent) {
    const target = { workspaceId: "ws-parity", tabId: `p${++count}`, cwd: "/p" };
    const hooks = {
      onFirstMessage: (text: string) => this.told.push(`first ${text}`),
      onProfile: (id: string) => this.told.push(`profile ${id}`),
      onTurnEnd: () => this.told.push("turn end"),
    };
    this.controller =
      agent === "claude" ? new ChatController(target, hooks) : new CodexController(target, hooks);
    tabs.set(this.controller.key, this);
  }

  line(dir: "sys" | "in" | "out", message: Message): void {
    this.controller.receive({ seq: ++this.seq, dir, message } as never);
  }

  program(message: Message): void {
    this.line("in", message);
    if (this.agent === "claude") this.claudeAnswers(message);
    else this.codexAnswers(message);
  }

  private claudeAnswers(message: Message): void {
    if (message.type === "user") {
      this.written.push(String((message.message as Message).content));
      this.line("out", { ...message, isReplay: true });
      return;
    }
    const subtype = String((message.request as Message | undefined)?.subtype);
    const response = refused.has(subtype)
      ? { subtype: "error", request_id: message.request_id, error: "no" }
      : { subtype: "success", request_id: message.request_id, response: {} };
    this.line("out", { type: "control_response", response });
  }

  private codexAnswers(message: Message): void {
    if (message.id === undefined) return;
    const params = message.params as Message;
    if (refused.has(String(message.method))) {
      this.line("out", { id: message.id, error: { message: "no" } });
      return;
    }
    const thread = { thread: { id: "t1" } };
    const turn = { id: `turn-${this.turn}` };
    const results: Record<string, () => unknown> = {
      "thread/start": () => thread,
      "thread/resume": () => thread,
      "turn/start": () => {
        this.written.push((params.input as { text: string }[])[0].text);
        turn.id = `turn-${++this.turn}`;
        this.line("out", { method: "turn/started", params: { threadId: "t1", turn } });
        return { turn };
      },
    };
    this.line("out", { id: message.id, result: results[String(message.method)]?.() ?? {} });
  }

  async open(): Promise<void> {
    await this.controller.open();
    this.opened = true;
    this.controller.flushNow();
  }

  endTurn(): void {
    if (this.agent === "claude") this.line("out", { type: "result", subtype: "success" });
    else
      this.line("out", {
        method: "turn/completed",
        params: { threadId: "t1", turn: { id: `turn-${this.turn}`, status: "completed" } },
      });
    this.controller.flushNow();
  }

  get queue(): string[] {
    return this.controller.state.queue.map(({ text, status }) =>
      status ? `${text} (${status})` : text,
    );
  }
}

const tabs = new Map<string, Tab>();
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

afterEach(() => {
  for (const tab of tabs.values()) tab.controller.dispose();
  tabs.clear();
  startFailure = undefined;
  refused = new Set();
  gone = false;
  duringReplay = undefined;
});

const failureOf = (run: () => unknown) =>
  Promise.resolve()
    .then(run)
    .then(
      () => "",
      (error: Error) => error.message.replace(/Claude|Codex/, "The agent"),
    );

describe.each(["claude", "codex"] as const)("a %s tab", (agent) => {
  test("opens, sends and tells the first message and the turn's end once", async () => {
    const tab = new Tab(agent);
    await tab.open();
    expect(tab.controller.state.phase).toBe("ready");
    await tab.controller.send("hello");
    tab.endTurn();
    expect(tab.written).toEqual(["hello"]);
    expect(tab.told).toEqual(["first hello", "turn end"]);
  });

  test("keeps a message for after the turn, and sends it then", async () => {
    const tab = new Tab(agent);
    await tab.open();
    await tab.controller.send("one");
    tab.controller.flushNow();
    expect(tab.controller.model.running).toBe(true);
    const id = tab.controller.enqueue("two") ?? "";
    tab.controller.enqueue("three");
    expect(tab.queue).toEqual(["two", "three"]);
    expect(tab.controller.editQueued(id, "two, changed")).toBe(true);
    expect(tab.controller.removeQueued("unknown")).toBeUndefined();
    tab.endTurn();
    await settle();
    expect(tab.written).toEqual(["one", "two, changed"]);
    expect(tab.queue).toEqual(["three"]);
  });

  test("tells why the program did not start, and starts again when asked", async () => {
    const tab = new Tab(agent);
    startFailure = "no such command";
    await tab.controller.open();
    expect(tab.controller.state).toMatchObject({ phase: "failed", error: "no such command" });
    expect(await failureOf(() => tab.controller.send("hi"))).not.toBe("");
    expect(tab.queue).toEqual([]);
    startFailure = undefined;
    await tab.controller.send("again");
    expect(tab.written).toEqual(["again"]);
  });

  test("fails to start when the program refuses to begin", async () => {
    refused = new Set(["initialize"]);
    const tab = new Tab(agent);
    await tab.controller.open();
    expect(tab.controller.state).toMatchObject({ phase: "failed", error: "no" });
    expect(tab.controller.model.process).toBe("exited");
  });

  test("goes on after the connection returns", async () => {
    const tab = new Tab(agent);
    await tab.open();
    tab.controller.held();
    expect(tab.controller.state.phase).toBe("held");
    tab.controller.enqueue("while away");
    expect(tab.written).toEqual([]);
    await tab.controller.resync();
    await settle();
    expect(tab.written).toEqual(["while away"]);
  });

  test("starts again for a waiting message when the program is gone", async () => {
    const tab = new Tab(agent);
    await tab.open();
    tab.controller.held();
    tab.controller.enqueue("while away");
    gone = true;
    await tab.controller.resync();
    await settle();
    expect(tab.controller.state.phase).toBe("ready");
    expect(tab.written).toEqual(["while away"]);
  });

  test("leaves a closed tab closed when the connection returns", async () => {
    const tab = new Tab(agent);
    await tab.open();
    duringReplay = () => tab.controller.dispose();
    await tab.controller.resync();
    expect(tab.controller.state.phase).toBe("idle");
  });

  test("refuses everything else while the conversation changes, then goes on", async () => {
    const tab = new Tab(agent);
    await tab.open();
    const session = tab.controller.sandboxSession;
    const change = tab.controller.switchProfile("other");
    const message = "The agent is changing the conversation";
    expect(tab.controller.sandboxSession).toBeNull();
    expect(await failureOf(() => tab.controller.enqueue("x"))).toBe(message);
    expect(await failureOf(() => tab.controller.restart())).toBe(message);
    expect(await failureOf(() => tab.controller.switchProfile("third"))).toBe(message);
    await change;
    expect(tab.told).toEqual(["profile other"]);
    expect(tab.controller.profileId).toBe("other");
    expect(tab.controller.sandboxSession).not.toBe(session);
    expect(tab.controller.state.phase).toBe("ready");
  });

  test("puts everything back when the change fails", async () => {
    const tab = new Tab(agent);
    await tab.open();
    await tab.controller.send("kept");
    tab.endTurn();
    const { profileId } = tab.controller;
    const { items } = tab.controller.model;
    startFailure = "no such profile";
    expect(await failureOf(() => tab.controller.switchProfile("other"))).toBe("no such profile");
    expect(tab.controller.profileId).toBe(profileId);
    expect(tab.controller.state).toMatchObject({ phase: "failed", error: "no such profile" });
    expect(tab.controller.model.items.slice(0, items.length)).toEqual(items);
    startFailure = undefined;
    await tab.controller.send("after");
    expect(tab.written).toEqual(["kept", "after"]);
  });

  test("answers a request once", async () => {
    const tab = new Tab(agent);
    await tab.open();
    await tab.controller.send("run it");
    if (agent === "claude")
      tab.line("out", {
        type: "control_request",
        request_id: "r1",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
      });
    else
      tab.line("out", {
        id: 7,
        method: "item/commandExecution/requestApproval",
        params: { threadId: "t1", turnId: "turn-1", itemId: "i1", command: "ls" },
      });
    tab.controller.flushNow();
    const [request] = tab.controller.model.permissions;
    const answers: Message[] = [];
    const program = tab.program.bind(tab);
    tab.program = (message) => {
      answers.push(message);
      program(message);
    };
    await tab.controller.answerPermission(request, { kind: "allow" });
    await tab.controller.answerPermission(request, { kind: "allow" });
    expect(answers).toHaveLength(1);
    expect(tab.controller.model.permissions).toEqual([]);
  });
});
