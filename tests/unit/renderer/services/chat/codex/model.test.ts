import { describe, expect, test } from "bun:test";
import { CODEX_INIT_PROMPT } from "../../../../../../src/renderer/services/chat/codex/commands";
import {
  applyCodexLines,
  type CodexModel,
  emptyCodexModel,
  hunksOf,
  modeOf,
  nextThreadModel,
  originalsFor,
  shellName,
  shownCommand,
  shownUserText,
} from "../../../../../../src/renderer/services/chat/codex/model";
import type {
  AssistantItem,
  ChatLine,
  UserItem,
} from "../../../../../../src/renderer/services/chat/model";
import { agentsOf, jobsOf } from "../../../../../../src/renderer/services/chat/panel";
import { activityOf } from "../../../../../../src/renderer/services/chat/running";
import { emptyTabState } from "../../../../../../src/renderer/services/chat/store";
import { chatPanelOf } from "../../../../../../src/renderer/services/remote/chat-panel";

let seq = 0;
const out = (message: unknown): ChatLine => ({ seq: ++seq, dir: "out", message, at: 1000 });
const inn = (message: unknown): ChatLine => ({ seq: ++seq, dir: "in", message, at: 1000 });
const sys = (message: unknown): ChatLine => ({ seq: ++seq, dir: "sys", message, at: 1000 });
const note = (method: string, params: unknown) => out({ method, params });

function run(lines: ChatLine[], from: CodexModel = emptyCodexModel()): CodexModel {
  return applyCodexLines(from, lines, 1000);
}

const T = "thr_1";

const activity = (model: CodexModel) =>
  activityOf({
    agents: agentsOf(model),
    jobs: jobsOf(model),
    tools: model.tools,
    items: model.items,
    turnRunning: model.running,
  });

function started(): ChatLine[] {
  return [
    sys({ event: "start", pid: 1 }),
    inn({ id: "app-1", method: "initialize", params: { clientInfo: { name: "nexus-code" } } }),
    out({ id: "app-1", result: { userAgent: "codex/0.166.0" } }),
    inn({ id: "app-2", method: "thread/start", params: { cwd: "/w" } }),
    out({
      id: "app-2",
      result: {
        thread: { id: T, cliVersion: "0.166.0", name: null, turns: [] },
        model: "gpt-5.5-codex",
        cwd: "/w",
        approvalPolicy: "on-request",
        sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
        reasoningEffort: "medium",
      },
    }),
  ];
}

test("a known child leaves running on its own terminal signal after the parent turn ends", () => {
  const child = "child";
  const sibling = "sibling";
  const status = (threadId: string, type: string, method = "thread/statusChanged") =>
    note(method, {
      threadId,
      status: { type, ...(type === "active" ? { activeFlags: ["waitingOnApproval"] } : {}) },
    });
  const launch = run([
    ...started(),
    note("turn/started", { threadId: T, turn: { id: "parent" } }),
    note("item/completed", {
      threadId: T,
      turnId: "parent",
      item: {
        type: "collabAgentToolCall",
        id: "spawn",
        tool: "spawnAgent",
        status: "completed",
        senderThreadId: T,
        receiverThreadIds: [child, sibling],
        agentsStates: { child: { status: "running" }, sibling: { status: "running" } },
      },
    }),
    note("turn/completed", { threadId: T, turn: { id: "parent", status: "completed", items: [] } }),
    status("unrelated", "idle"),
    status(child, "active"),
  ]);
  expect(activity(launch).running.map((row) => row.key)).toEqual([child, sibling]);
  const cases = [
    { end: [status(child, "idle")], expected: "completed" },
    { end: [status(child, "idle", "thread/status/changed")], expected: "completed" },
    { end: [status(child, "systemError")], expected: "failed" },
    {
      end: [
        note("turn/completed", {
          threadId: child,
          turn: { id: "child-turn", status: "interrupted", items: [] },
        }),
        status(child, "idle"),
      ],
      expected: "stopped",
    },
  ];
  for (const { end, expected } of cases) {
    const model = run(end, launch);
    const rows = activity(model);
    expect(rows.running.map((row) => row.key)).toEqual([sibling]);
    expect(rows.ended).toMatchObject([{ key: child, status: expected, endedAt: 1000 }]);
    expect(model.lastResult?.subtype).toBe("completed");
  }
});

test("Codex commands move from running to ended on the panel with their own lifecycle", () => {
  const turnId = "turn_1";
  const command = (id: string, detail: Record<string, unknown> = {}) => ({
    id,
    type: "commandExecution",
    command: id,
    status: "inProgress",
    ...detail,
  });
  const item = (
    event: "started" | "completed",
    commandItem: ReturnType<typeof command>,
    at: number,
  ) => ({ ...note(`item/${event}`, { threadId: T, turnId, item: commandItem }), at });
  const turnEnd = (status: string, items: unknown[] = []) => ({
    ...note("turn/completed", { threadId: T, turn: { id: turnId, status, items } }),
    at: 6_000,
  });

  const startCommands = (observedTurnId = turnId) =>
    run([
      ...started(),
      ...sendTurn("run both", "c1", observedTurnId),
      item("started", command("foreground"), 1_000),
      item(
        "started",
        command("background", { source: "unifiedExecStartup", processId: "42" }),
        1_000,
      ),
      item("started", command("quick"), 1_000),
      item("completed", command("quick", { status: "completed" }), 1_100),
    ]);
  const base = startCommands();
  expect(activity(base).running.map((row) => row.description)).toEqual([
    "foreground",
    "background",
  ]);
  expect(activity(base).ended).toEqual([]);

  const cases = [
    {
      end: [
        item("completed", command("foreground", { status: "completed" }), 5_000),
        turnEnd("completed"),
      ],
      status: "completed",
      background: "running",
    },
    { end: [turnEnd("completed")], status: "stopped", background: "running" },
    {
      from: startCommands("previous-turn"),
      end: [turnEnd("completed")],
      status: "stopped",
      background: "running",
    },
    { end: [turnEnd("interrupted")], status: "stopped", background: "running" },
    {
      end: [turnEnd("failed", [command("foreground", { status: "failed", exitCode: 1 })])],
      status: "failed",
      background: "running",
    },
    {
      end: [{ ...sys({ event: "exit", code: 1 }), at: 6_000 }],
      status: "stopped",
      background: "stopped",
    },
  ];
  for (const { end, status, background, from = base } of cases) {
    const model = run(end, from);
    expect(model.running).toBe(false);
    const rows = activity(model);
    expect(rows.ended).toContainEqual(
      expect.objectContaining({ description: "foreground", status }),
    );
    expect([...rows.running, ...rows.ended]).toContainEqual(
      expect.objectContaining({ description: "background", status: background, waited: false }),
    );
    const panel = chatPanelOf({ agent: "codex", title: "", chat: { ...emptyTabState(), model } });
    expect(panel.tasks.map(({ description, status }) => ({ description, status }))).toEqual(
      expect.arrayContaining([
        { description: "foreground", status },
        { description: "background", status: background },
      ]),
    );
  }
  const stillRunning = run(
    [
      turnEnd("completed"),
      note("turn/started", { threadId: T, turn: { id: "next" } }),
      item("completed", command("background", { status: "inProgress", processId: "42" }), 7_000),
    ],
    base,
  );
  expect(activity(stillRunning).running).toMatchObject([
    { description: "background", waited: false },
  ]);
  const ended = run(
    [item("completed", command("background", { status: "completed", exitCode: 0 }), 8_000)],
    stillRunning,
  );
  expect(activity(ended).running).toEqual([]);
  expect(activity(ended).ended[0]).toMatchObject({
    description: "background",
    status: "completed",
    endedAt: 8_000,
  });
  expect(ended.running).toBe(true);
});

test("keeps the latest own-thread plan and ignores a child thread's plan", () => {
  const plan = (threadId: string, steps: unknown[]) =>
    note("turn/plan/updated", { threadId, turnId: "turn_1", plan: steps });
  const model = run([
    ...started(),
    plan(T, [
      { step: "Read the project", status: "completed" },
      { step: "Edit", status: "inProgress" },
    ]),
    plan("child", [{ step: "Other work", status: "pending" }]),
  ]);
  expect(model.plan).toEqual([
    { content: "Read the project", status: "completed" },
    { content: "Edit", status: "in_progress" },
  ]);
  expect(run([plan(T, [])], model).plan).toEqual([]);
  expect(nextThreadModel(model).plan).toBeUndefined();
});

test("a correlated remote Codex send appears once after app-server acceptance", () => {
  const clientId = "peer-6745e6bb-a47f-483d-9f34-98e3fe3dcb50";
  const sent = inn({
    id: "remote-request",
    method: "turn/start",
    params: {
      threadId: T,
      clientUserMessageId: clientId,
      input: [{ type: "text", text: "repeat" }],
    },
  });
  const staged = run([...started(), sent]);
  expect(staged.items).toEqual([]);
  const rejected = run([out({ id: "remote-request", error: { message: "rejected" } })], staged);
  expect(rejected.items.some((item) => item.kind === "user")).toBe(false);
  const success = run([out({ id: "remote-request", result: { turn: { id: "turn-1" } } })], staged);
  const confirmed = run(
    [
      note("item/started", {
        threadId: T,
        turnId: "turn-1",
        item: {
          type: "userMessage",
          id: "server-item",
          clientId,
          content: [{ type: "text", text: "repeat" }],
        },
      }),
    ],
    success,
  );
  expect(confirmed.items).toMatchObject([
    { kind: "user", key: `u-${clientId}`, state: "taken", uuid: "server-item", text: "repeat" },
  ]);
});

function sendTurn(text: string, clientId = "c1", turnId = "turn_1"): ChatLine[] {
  return [
    inn({
      id: `app-t-${clientId}`,
      method: "turn/start",
      params: {
        threadId: T,
        clientUserMessageId: clientId,
        input: [{ type: "text", text, text_elements: [] }],
      },
    }),
    out({
      id: `app-t-${clientId}`,
      result: { turn: { id: turnId, items: [], status: "inProgress" } },
    }),
    note("turn/started", { threadId: T, turn: { id: turnId, items: [], status: "inProgress" } }),
    note("item/started", {
      threadId: T,
      turnId,
      item: {
        type: "userMessage",
        id: "item_u1",
        clientId,
        content: [{ type: "text", text, text_elements: [] }],
      },
    }),
  ];
}

describe("codex model", () => {
  test("a message keeps the turn it went into, which a resumed thread keeps too", () => {
    const live = run([...started(), ...sendTurn("run the tests", "c1", "turn_7")]);
    const sent = live.items.find((i) => i.kind === "user") as UserItem;
    expect([sent.key, sent.uuid, sent.turnId]).toEqual(["u-c1", "item_u1", "turn_7"]);
    const resumed = run([
      sys({ event: "start", pid: 2 }),
      inn({ id: "app-r", method: "thread/resume", params: { threadId: T } }),
      out({
        id: "app-r",
        result: {
          thread: {
            id: T,
            turns: [
              {
                id: "turn_7",
                items: [
                  {
                    type: "userMessage",
                    id: "item_9",
                    content: [{ type: "text", text: "run the tests", text_elements: [] }],
                  },
                ],
              },
            ],
          },
        },
      }),
    ]);
    const again = resumed.items.find((i) => i.kind === "user") as UserItem;
    expect([again.uuid, again.turnId]).toEqual(["item_9", "turn_7"]);
  });

  test("only this thread's service tier follows settings updates, including a reset", () => {
    const set = (id: string, tier: string | null) =>
      note("thread/settings/updated", {
        threadId: id,
        threadSettings: { serviceTier: tier },
      });
    const fast = run([...started(), set(T, "priority"), set("child", null)]);
    expect(fast.serviceTier).toBe("priority");
    expect(run([set(T, null)], fast).serviceTier).toBeNull();
  });

  test("reports compaction as soon as it is asked for", () => {
    const asked = run([
      ...started(),
      inn({ id: "compact-req", method: "thread/compact/start", params: { threadId: T } }),
    ]);
    expect(asked.running).toBe(true);
    expect(asked.turn?.status).toBe("compacting");
    const turnId = "compact-2";
    const item = { threadId: T, turnId, item: { id: "c2", type: "contextCompaction" } };
    const working = run(
      [
        out({ id: "compact-req", result: {} }),
        note("turn/started", { threadId: T, turn: { id: turnId } }),
        note("item/started", item),
      ],
      asked,
    );
    expect(working.turn?.status).toBe("compacting");
    const done = run(
      [
        note("item/completed", item),
        note("turn/completed", { threadId: T, turn: { id: turnId, status: "completed" } }),
      ],
      working,
    );
    expect(done.running).toBe(false);
    expect(done.turn).toBeNull();
    expect(done.items.at(-1)).toMatchObject({ kind: "notice", code: "compacted" });
  });

  test("stops reporting compaction when the request fails or only a compacted notice arrives", () => {
    const ask = () =>
      inn({ id: "compact-req", method: "thread/compact/start", params: { threadId: T } });
    const failed = run([
      ...started(),
      ask(),
      out({ id: "compact-req", error: { message: "no thread" } }),
    ]);
    expect(failed.running).toBe(false);
    expect(failed.turn).toBeNull();
    expect(failed.items.at(-1)).toMatchObject({
      kind: "notice",
      code: "error",
      detail: "no thread",
    });
    const noticed = run([...started(), ask(), note("thread/compacted", { threadId: T })]);
    expect(noticed.running).toBe(false);
    expect(noticed.items.at(-1)).toMatchObject({ kind: "notice", code: "compacted" });
  });

  test("reports compaction until its item completes or the turn is interrupted", () => {
    const turnId = "compact-1";
    const params = { threadId: T, turnId, item: { id: "c", type: "contextCompaction" } };
    const working = run([
      ...started(),
      note("turn/started", { threadId: T, turn: { id: turnId } }),
      note("item/started", params),
    ]);
    expect(working.turn?.status).toBe("compacting");
    expect(Object.keys(working.tools)).toHaveLength(0);
    const completed = run([note("item/completed", params)], working);
    expect(completed.turn?.status).toBeUndefined();
    expect(completed.items.at(-1)).toMatchObject({ kind: "notice", code: "compacted" });
    const stopped = run(
      [note("turn/completed", { threadId: T, turn: { id: turnId, status: "interrupted" } })],
      working,
    );
    expect(stopped.turn).toBeNull();
    expect(stopped.items.at(-1)).toMatchObject({ kind: "notice", code: "interrupted" });
  });

  test("a started thread tells its settings", () => {
    const m = run(started());
    expect(m.process).toBe("running");
    expect(m.threadId).toBe(T);
    expect(m.model).toBe("gpt-5.5-codex");
    expect(m.effort).toBe("medium");
    expect(m.permissionMode).toBe("auto");
    expect(m.confirmedPermissionMode).toBe("auto");
    expect(m.version).toBe("0.166.0");
    expect(Object.keys(m.outgoing)).toEqual([]);
  });

  test("delegatable mode follows the accepted turn and clears on restart", () => {
    const pending = run([
      ...started(),
      inn({
        id: "app-turn",
        method: "turn/start",
        params: {
          threadId: T,
          sandboxPolicy: { type: "dangerFullAccess" },
          approvalPolicy: "never",
        },
      }),
    ]);
    expect(pending.permissionMode).toBe("fullAccess");
    expect(pending.confirmedPermissionMode).toBe("auto");
    expect(pending.sandboxMode).toBe("auto");
    const running = run([out({ id: "app-turn", result: { turn: { id: "t1" } } })], pending);
    expect(running.confirmedPermissionMode).toBe("fullAccess");
    expect(running.sandboxMode).toBe("fullAccess");
    expect(run([sys({ event: "start", pid: 2 })], running).sandboxMode).toBeUndefined();
    expect(run([sys({ event: "start", pid: 2 })], running).confirmedPermissionMode).toBeUndefined();
    const stillAsks = run(
      [
        note("thread/settings/updated", {
          threadId: T,
          threadSettings: {
            sandboxPolicy: { type: "dangerFullAccess" },
            approvalPolicy: "on-request",
          },
        }),
      ],
      running,
    );
    expect(stillAsks.confirmedPermissionMode).toBeUndefined();
    expect(stillAsks.sandboxMode).toBe("fullAccess");
  });

  test("a turn: the message, streamed thinking and answer, a command", () => {
    const m = run([
      ...started(),
      ...sendTurn("list files"),
      note("item/started", {
        threadId: T,
        turnId: "turn_1",
        item: { type: "reasoning", id: "r1", summary: [], content: [] },
      }),
      note("item/reasoning/summaryTextDelta", {
        threadId: T,
        turnId: "turn_1",
        itemId: "r1",
        delta: "Looking",
        summaryIndex: 0,
      }),
      note("item/completed", {
        threadId: T,
        turnId: "turn_1",
        item: { type: "reasoning", id: "r1", summary: ["Looking at files"], content: [] },
      }),
      note("item/started", {
        threadId: T,
        turnId: "turn_1",
        item: {
          type: "commandExecution",
          id: "c1",
          command: "ls",
          cwd: "/w",
          status: "inProgress",
          aggregatedOutput: null,
          exitCode: null,
        },
      }),
      note("item/commandExecution/outputDelta", {
        threadId: T,
        turnId: "turn_1",
        itemId: "c1",
        delta: "a.txt\n",
      }),
      note("item/completed", {
        threadId: T,
        turnId: "turn_1",
        item: {
          type: "commandExecution",
          id: "c1",
          command: "ls",
          cwd: "/w",
          status: "completed",
          aggregatedOutput: "a.txt\nb.txt\n",
          exitCode: 0,
        },
      }),
      note("item/agentMessage/delta", {
        threadId: T,
        turnId: "turn_1",
        itemId: "m1",
        delta: "Two ",
      }),
      note("item/agentMessage/delta", {
        threadId: T,
        turnId: "turn_1",
        itemId: "m1",
        delta: "files",
      }),
    ]);
    expect(m.running).toBe(true);
    expect(m.turnId).toBe("turn_1");
    const user = m.items[0] as UserItem;
    expect(user).toMatchObject({
      kind: "user",
      text: "list files",
      state: "taken",
      uuid: "item_u1",
    });
    const answer = m.items[1] as AssistantItem;
    expect(answer.blocks).toEqual([
      { type: "thinking", text: "Looking at files" },
      { type: "tool", toolUseId: "c1" },
      { type: "text", text: "Two files" },
    ]);
    expect(m.tools.c1).toMatchObject({
      name: "Bash",
      input: { command: "ls" },
      status: "done",
      result: { text: "a.txt\nb.txt\n", structured: { stdout: "a.txt\nb.txt\n" } },
    });

    const done = run(
      [
        note("item/completed", {
          threadId: T,
          turnId: "turn_1",
          item: { type: "agentMessage", id: "m1", text: "Two files." },
        }),
        note("turn/completed", {
          threadId: T,
          turn: { id: "turn_1", items: [], status: "completed", durationMs: 900 },
        }),
      ],
      m,
    );
    expect(done.running).toBe(false);
    expect(done.turnId).toBeUndefined();
    expect((done.items[1] as AssistantItem).blocks[2]).toEqual({
      type: "text",
      text: "Two files.",
    });
    expect(done.lastResult).toMatchObject({
      subtype: "completed",
      outcome: "completed",
      durationMs: 900,
      at: 1000,
    });
  });

  test("an item id used again in a later turn is that turn's", () => {
    const answer = (turnId: string, text: string) => [
      note("item/agentMessage/delta", { threadId: T, turnId, itemId: "m1", delta: text }),
      note("item/completed", {
        threadId: T,
        turnId,
        item: { type: "agentMessage", id: "m1", text, phase: null },
      }),
      note("turn/completed", {
        threadId: T,
        turn: { id: turnId, items: [], status: "completed", error: null },
      }),
    ];
    const m = run([
      ...started(),
      ...sendTurn("one", "c1", "turn_1"),
      ...answer("turn_1", "first"),
      ...sendTurn("two", "c2", "turn_2"),
      ...answer("turn_2", "second"),
    ]);
    const texts = m.items
      .filter((i): i is AssistantItem => i.kind === "assistant")
      .map((i) => i.blocks.map((b) => (b.type === "tool" ? "" : b.text)).join(""));
    expect(texts).toEqual(["first", "second"]);
  });

  test("a message the app sent shows at once, then as taken", () => {
    const begin = started();
    const [request] = sendTurn("hi", "c9");
    const sent = run([...begin, request]);
    expect(sent.items[0]).toMatchObject({ kind: "user", key: "u-c9", text: "hi", state: "sent" });
    expect(sent.running).toBe(true);
    const echoed = run(sendTurn("hi", "c9").slice(1), sent);
    expect(echoed.items).toHaveLength(1);
    expect(echoed.items[0]).toMatchObject({ state: "taken", uuid: "item_u1" });
  });

  test("a command's approval is a permission, and declining it denies the call", () => {
    const command = {
      type: "commandExecution",
      id: "c2",
      command: "rm x",
      cwd: "/w",
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    };
    const asked = run([
      ...started(),
      ...sendTurn("remove x"),
      note("item/started", { threadId: T, turnId: "turn_1", item: command }),
      out({
        id: 0,
        method: "item/commandExecution/requestApproval",
        params: { threadId: T, turnId: "turn_1", itemId: "c2", command: "rm x", reason: "deletes" },
      }),
    ]);
    expect(asked.permissions).toEqual([
      expect.objectContaining({
        requestId: "0",
        toolName: "Bash",
        displayName: "Shell",
        input: { command: "rm x", cwd: "/w" },
        description: "deletes",
        toolUseId: "c2",
      }),
    ]);
    const declined = run([inn({ id: 0, result: { decision: "decline" } })], asked);
    expect(declined.permissions).toEqual([]);
    expect(declined.requests).toEqual({});
    expect(declined.tools.c2.status).toBe("denied");
    const after = run(
      [
        note("item/completed", {
          threadId: T,
          turnId: "turn_1",
          item: { ...command, status: "declined" },
        }),
      ],
      declined,
    );
    expect(after.tools.c2.status).toBe("denied");
  });

  test("a patch: a row for each file, and an approval that previews them", () => {
    const item = {
      type: "fileChange",
      id: "p1",
      status: "inProgress",
      changes: [
        { path: "/w/new.txt", kind: { type: "add" }, diff: "hello\n" },
        {
          path: "/w/a.txt",
          kind: { type: "update", move_path: null },
          diff: "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n",
        },
      ],
    };
    const m = run([
      ...started(),
      ...sendTurn("edit"),
      note("item/started", { threadId: T, turnId: "turn_1", item }),
      out({
        id: 1,
        method: "item/fileChange/requestApproval",
        params: { threadId: T, turnId: "turn_1", itemId: "p1", reason: null },
      }),
    ]);
    expect((m.items[1] as AssistantItem).blocks).toEqual([
      { type: "tool", toolUseId: "p1:0" },
      { type: "tool", toolUseId: "p1:1" },
    ]);
    expect(m.tools["p1:0"]).toMatchObject({
      name: "Write",
      input: { file_path: "/w/new.txt" },
      result: { structured: { type: "create", structuredPatch: [{ lines: ["+hello"] }] } },
    });
    expect(m.tools["p1:1"]).toMatchObject({
      name: "Edit",
      result: { structured: { structuredPatch: [{ lines: ["-old", "+new"] }] } },
    });
    const [permission] = m.permissions;
    expect(permission).toMatchObject({
      toolName: "Edit",
      input: { file_path: "/w/new.txt, /w/a.txt" },
    });
    expect(permission.preview?.result?.structured).toEqual({
      structuredPatch: [
        { lines: ["/w/new.txt", "+hello"] },
        { lines: ["/w/a.txt", "-old", "+new"] },
      ],
    });
  });

  test("a moved file: its row and its approval name both paths, without Codex's tail", () => {
    const from = "C:\\w\\src\\a.txt";
    const to = "C:\\w\\lib\\b.txt";
    const item = {
      type: "fileChange",
      id: "p2",
      status: "inProgress",
      changes: [
        {
          path: from,
          kind: { type: "update", move_path: to },
          diff: `@@ -1,3 +1,3 @@\n alpha\n-beta\n+BETA\n gamma\n\n\nMoved to: ${to}`,
        },
      ],
    };
    const m = run([
      ...started(),
      ...sendTurn("move"),
      note("item/started", { threadId: T, turnId: "turn_1", item }),
      out({
        id: 1,
        method: "item/fileChange/requestApproval",
        params: { threadId: T, turnId: "turn_1", itemId: "p2", reason: null },
      }),
    ]);
    const lines = [" alpha", "-beta", "+BETA", " gamma"];
    expect(m.tools["p2:0"]).toMatchObject({
      name: "Edit",
      input: { file_path: to, moved_from: from },
      result: { structured: { structuredPatch: [{ lines }] } },
    });
    const [permission] = m.permissions;
    expect(permission.input).toEqual({ file_path: `${from} → ${to}` });
    expect(permission.preview?.result?.structured).toEqual({
      structuredPatch: [{ lines: [`${from} → ${to}`, ...lines] }],
    });
  });

  test("a question from the model shows as AskUserQuestion", () => {
    const m = run([
      ...started(),
      ...sendTurn("ask me"),
      out({
        id: 2,
        method: "item/tool/requestUserInput",
        params: {
          threadId: T,
          turnId: "turn_1",
          itemId: "q1",
          questions: [
            {
              id: "color",
              header: "Color",
              question: "Which color?",
              isOther: true,
              isSecret: false,
              options: [{ label: "Red", description: "warm" }],
            },
            {
              id: "background",
              header: "Background",
              question: "Which color?",
              options: [{ label: "Blue", description: "cool" }],
            },
          ],
        },
      }),
    ]);
    expect(m.permissions[0]).toMatchObject({
      toolName: "AskUserQuestion",
      input: {
        questions: [
          {
            id: "color",
            question: "Which color?",
            header: "Color",
            multiSelect: false,
            options: [{ label: "Red", description: "warm" }],
          },
          {
            id: "background",
            question: "Which color?",
            header: "Background",
            options: [{ label: "Blue", description: "cool" }],
          },
        ],
      },
    });
    const resolved = run([note("serverRequest/resolved", { threadId: T, requestId: 2 })], m);
    expect(resolved.permissions).toEqual([]);
  });

  test("an interrupted turn stops its calls; a failed one tells its error once", () => {
    const base = run([
      ...started(),
      ...sendTurn("sleep"),
      note("item/started", {
        threadId: T,
        turnId: "turn_1",
        item: { type: "commandExecution", id: "c3", command: "sleep 9", status: "inProgress" },
      }),
      inn({ id: "app-i", method: "turn/interrupt", params: { threadId: T, turnId: "turn_1" } }),
    ]);
    expect(base.interrupting).toBe(true);
    const stopped = run(
      [
        note("turn/completed", {
          threadId: T,
          turn: { id: "turn_1", items: [], status: "interrupted" },
        }),
      ],
      base,
    );
    expect(stopped.tools.c3.status).toBe("stopped");
    expect(stopped.items.at(-1)).toMatchObject({ kind: "notice", code: "interrupted" });
    expect(stopped.interrupting).toBe(false);

    const failed = run([
      ...started(),
      ...sendTurn("go"),
      note("error", {
        threadId: T,
        turnId: "turn_1",
        error: { message: "quota" },
        willRetry: false,
      }),
      note("turn/completed", {
        threadId: T,
        turn: { id: "turn_1", items: [], status: "failed", error: { message: "quota" } },
      }),
    ]);
    expect(failed.items.filter((i) => i.kind === "notice")).toEqual([
      expect.objectContaining({ code: "error", detail: "quota" }),
    ]);
  });

  test("a retried error shows on the turn, not as a notice, until the model answers", () => {
    const retrying = (message: string) =>
      note("error", {
        threadId: T,
        turnId: "turn_1",
        error: {
          message,
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
          additionalDetails: "exceeded retry limit, last status: 429 Too Many Requests",
        },
        willRetry: true,
      });
    const m = run([...started(), ...sendTurn("go"), retrying("Reconnecting... 2/5")]);
    expect(m.turn?.retry).toEqual({
      attempt: 2,
      maxRetries: 5,
      at: 1000,
      status: 429,
      reason: "rate_limit",
    });
    expect(m.items.some((i) => i.kind === "notice")).toBe(false);

    const dropped = run([
      ...started(),
      ...sendTurn("go"),
      note("error", { threadId: T, turnId: "turn_1", error: { message: "busy" }, willRetry: true }),
    ]);
    expect(dropped.turn?.retry).toEqual({ attempt: 1, at: 1000, reason: "connection" });

    const answered = run(
      [
        note("item/agentMessage/delta", {
          threadId: T,
          turnId: "turn_1",
          itemId: "a",
          delta: "hi",
        }),
      ],
      m,
    );
    expect(answered.turn?.retry).toBeUndefined();
  });

  const notResumed = (): ChatLine[] => [
    sys({ event: "start", pid: 2 }),
    inn({ id: "app-r", method: "thread/resume", params: { threadId: T } }),
    out({
      id: "app-r",
      error: { code: -32600, message: `no rollout found for thread id ${T}` },
    }),
    ...started().slice(3),
  ];

  test("a conversation that cannot be resumed says so, not the server's error", () => {
    const m = run([...started(), ...sendTurn("hello"), ...notResumed()]);
    expect(m.items.at(-1)).toEqual(
      expect.objectContaining({
        kind: "notice",
        code: "not_resumed",
        detail: `no rollout found for thread id ${T}`,
      }),
    );
    expect(m.threadId).toBe(T);
    expect(m.outgoing).toEqual({});
  });

  test("a thread that never had a turn starts over without a word", () => {
    const once = run([...started(), ...notResumed()]);
    expect(once.items).toEqual([]);
    expect(once.threadId).toBe(T);
    const withNotice = run(notResumed(), {
      ...emptyCodexModel(),
      items: [{ kind: "notice", key: "n0", code: "not_resumed" }],
    });
    expect(withNotice.items).toHaveLength(1);
  });

  test("a resumed thread shows its turns", () => {
    const m = run([
      sys({ event: "start", pid: 1 }),
      inn({ id: "app-r", method: "thread/resume", params: { threadId: T } }),
      out({
        id: "app-r",
        result: {
          thread: {
            id: T,
            turns: [
              {
                id: "turn_0",
                status: "completed",
                items: [
                  {
                    type: "userMessage",
                    id: "u0",
                    clientId: null,
                    content: [{ type: "text", text: "earlier" }],
                  },
                  { type: "agentMessage", id: "m0", text: "answer" },
                ],
              },
            ],
          },
          model: "gpt-5.5-codex",
          sandbox: { type: "readOnly" },
        },
      }),
    ]);
    expect(m.permissionMode).toBe("readOnly");
    expect(m.items).toEqual([
      expect.objectContaining({ kind: "user", text: "earlier", uuid: "u0", state: "taken" }),
      expect.objectContaining({ kind: "assistant", blocks: [{ type: "text", text: "answer" }] }),
    ]);
  });

  test("a resumed turn shows its items in the order they started", () => {
    const m = run([
      sys({ event: "start", pid: 1 }),
      inn({ id: "app-r", method: "thread/resume", params: { threadId: T } }),
      out({
        id: "app-r",
        result: {
          thread: {
            id: T,
            turns: [
              {
                id: "turn_0",
                status: "completed",
                items: [
                  {
                    type: "userMessage",
                    id: "u0",
                    clientId: null,
                    content: [{ type: "text", text: "run it" }],
                    startedAtMs: 1000,
                  },
                  { type: "agentMessage", id: "m0", text: "DONE", startedAtMs: 5000 },
                  {
                    type: "commandExecution",
                    id: "c0",
                    command: "/bin/bash -lc 'make'",
                    status: "completed",
                    exitCode: 0,
                    startedAtMs: 2000,
                  },
                ],
              },
            ],
          },
        },
      }),
    ]);
    const answer = m.items[1];
    expect(answer?.kind === "assistant" && answer.blocks.map((b) => b.type)).toEqual([
      "tool",
      "text",
    ]);
  });

  test("a resumed turn whose items do not say when they started keeps their order", () => {
    const m = run([
      sys({ event: "start", pid: 1 }),
      inn({ id: "app-r", method: "thread/resume", params: { threadId: T } }),
      out({
        id: "app-r",
        result: {
          thread: {
            id: T,
            turns: [
              {
                id: "turn_0",
                status: "completed",
                items: [
                  { type: "agentMessage", id: "m0", text: "first", startedAtMs: 5000 },
                  { type: "agentMessage", id: "m1", text: "second" },
                ],
              },
            ],
          },
        },
      }),
    ]);
    const answer = m.items[0];
    expect(answer?.kind === "assistant" && answer.blocks).toEqual([
      { type: "text", text: "first" },
      { type: "text", text: "second" },
    ]);
  });

  test("another thread's items are not the tab's", () => {
    const m = run([
      ...started(),
      ...sendTurn("go"),
      note("item/completed", {
        threadId: "thr_sub",
        turnId: "turn_x",
        item: { type: "agentMessage", id: "mx", text: "sub" },
      }),
    ]);
    expect(m.items).toHaveLength(1);
  });

  test("the program's exit ends its requests and turn", () => {
    const m = run([
      ...started(),
      ...sendTurn("go"),
      out({
        id: 3,
        method: "item/commandExecution/requestApproval",
        params: { threadId: T, turnId: "turn_1", itemId: "c9", command: "x" },
      }),
      sys({ event: "exit", code: 0 }),
    ]);
    expect(m.process).toBe("exited");
    expect(m.running).toBe(false);
    expect(m.permissions).toEqual([]);
    expect(m.requests).toEqual({});
    expect(m.threadId).toBe(T);
  });

  test("the files' originals the agent took are kept, whatever comes after", () => {
    const m = run([
      ...started(),
      sys({ event: "snapshot", path: "/w/a.ts", before: "old\r\n" }),
      sys({ event: "snapshot", path: "/w/new.ts", before: null }),
      sys({ event: "snapshot", path: "/w/odd.ts", before: 3 }),
      sys({ event: "exit", code: 0 }),
    ]);
    expect(m.originals).toEqual({ "/w/a.ts": "old\r\n", "/w/new.ts": null });
    expect(m.items.filter((item) => item.kind === "notice")).toHaveLength(1);
  });

  test("the models, the account and errors of the app's own requests", () => {
    const m = run([
      ...started(),
      inn({ id: "app-m", method: "model/list", params: {} }),
      out({
        id: "app-m",
        result: {
          data: [
            {
              id: "gpt-5.5-codex",
              model: "gpt-5.5-codex",
              displayName: "GPT-5.5 Codex",
              description: "Coding",
              serviceTiers: [{ id: "priority", name: "Fast", description: "2x speed" }],
              hidden: false,
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "" },
                { reasoningEffort: "high", description: "" },
              ],
            },
            { id: "old", model: "old", hidden: true },
          ],
        },
      }),
      inn({ id: "app-a", method: "account/read", params: {} }),
      out({
        id: "app-a",
        result: { account: { type: "chatgpt", email: "x@y.z" }, requiresOpenaiAuth: true },
      }),
      inn({ id: "app-f", method: "fuzzyFileSearch", params: { query: "a" } }),
      out({ id: "app-f", error: { code: -1, message: "no" } }),
    ]);
    expect(m.init?.models).toEqual([
      {
        value: "gpt-5.5-codex",
        displayName: "GPT-5.5 Codex",
        description: "Coding",
        serviceTiers: ["priority"],
        fastTier: { id: "priority", description: "2x speed", isDefault: false },
        supportedEffortLevels: ["low", "high"],
      },
    ]);
    expect(m.account).toEqual({ type: "chatgpt" });
    expect(m.signedOut).toBe(false);
    expect(m.items).toEqual([]);
  });

  test("a program not signed in says so", () => {
    const m = run([
      ...started(),
      inn({ id: "app-a", method: "account/read", params: {} }),
      out({ id: "app-a", result: { account: null, requiresOpenaiAuth: true } }),
    ]);
    expect(m.account).toBeNull();
    expect(m.signedOut).toBe(true);
    const signedIn = run([note("account/updated", { authMode: "chatgpt", planType: "plus" })], m);
    expect(signedIn.signedOut).toBe(false);
    expect(signedIn.account).toEqual({ type: "chatgpt" });
  });

  test("keeps the plan's usage limits as they are read and as they change", () => {
    const window = (usedPercent: number, windowDurationMins: number, resetsAt: number) => ({
      usedPercent,
      windowDurationMins,
      resetsAt,
    });
    const m = run([
      ...started(),
      inn({ id: "app-r", method: "account/rateLimits/read", params: {} }),
      out({
        id: "app-r",
        result: {
          rateLimits: {
            limitId: "codex",
            primary: window(20, 300, 1_700_000_000),
            secondary: window(8, 10080, 1_700_500_000),
            credits: null,
          },
        },
      }),
    ]);
    expect(m.rateLimits).toEqual({
      limitId: "codex",
      primary: { usedPercent: 20, windowMins: 300, resetsAt: 1_700_000_000 },
      secondary: { usedPercent: 8, windowMins: 10080, resetsAt: 1_700_500_000 },
    });
    const rolled = run(
      [
        note("account/rateLimits/updated", {
          rateLimits: {
            limitId: "codex",
            primary: window(35, 300, 1_700_000_000),
            secondary: null,
          },
        }),
      ],
      m,
    );
    expect(rolled.rateLimits?.primary?.usedPercent).toBe(35);
    expect(rolled.rateLimits?.secondary?.usedPercent).toBe(8);
    const other = run(
      [
        note("account/rateLimits/updated", {
          rateLimits: { limitId: "codex_other", primary: window(90, 300, 1_700_000_000) },
        }),
      ],
      rolled,
    );
    expect(other.rateLimits).toBe(rolled.rateLimits);
  });

  test("a read that finds no windows leaves the last ones shown", () => {
    const window = { usedPercent: 20, windowDurationMins: 300, resetsAt: 1_700_000_000 };
    const m = run([
      ...started(),
      inn({ id: "app-r1", method: "account/rateLimits/read", params: {} }),
      out({ id: "app-r1", result: { rateLimits: { limitId: "codex", primary: window } } }),
      inn({ id: "app-r2", method: "account/rateLimits/read", params: {} }),
      out({ id: "app-r2", result: { rateLimits: { limitId: "codex", primary: null } } }),
    ]);
    expect(m.rateLimits?.primary?.usedPercent).toBe(20);
  });

  test("a subagent's context size and compaction are not the tab's", () => {
    const usage = (threadId: string, totalTokens: number) =>
      note("thread/tokenUsage/updated", {
        threadId,
        turnId: "turn_x",
        tokenUsage: { last: { totalTokens }, modelContextWindow: 400_000 },
      });
    const m = run([
      ...started(),
      usage(T, 12_000),
      usage("thr_child", 90_000),
      note("thread/compacted", { threadId: "thr_child", turnId: "turn_x" }),
    ]);
    expect(m.tokens).toEqual({ used: 12_000, window: 400_000 });
    expect(m.items).toEqual([]);
  });

  test("an API-key sign-in has no limits to read, and says nothing of it", () => {
    const m = run([
      ...started(),
      inn({ id: "app-r", method: "account/rateLimits/read", params: {} }),
      out({ id: "app-r", error: { code: -32600, message: "chatgpt authentication required" } }),
    ]);
    expect(m.rateLimits).toBeUndefined();
    expect(m.items).toEqual([]);
  });

  test("a turn that could not start ends the wait and says why", () => {
    const begin = started();
    const [request] = sendTurn("go");
    const m = run([
      ...begin,
      request,
      out({ id: "app-t-c1", error: { message: "not signed in" } }),
    ]);
    expect(m.running).toBe(false);
    expect(m.items.at(-1)).toMatchObject({
      kind: "notice",
      code: "error",
      detail: "not signed in",
    });
  });
});

describe("codex helpers", () => {
  test("modeOf reads policies and modes", () => {
    expect(modeOf({ type: "dangerFullAccess" })).toBe("fullAccess");
    expect(modeOf("read-only")).toBe("readOnly");
    expect(modeOf("workspace-write")).toBe("auto");
    expect(modeOf({ type: "externalSandbox" })).toBeUndefined();
  });

  test("shownCommand drops the shell Codex runs a command in", () => {
    expect(shownCommand("/bin/bash -lc 'printf hi > note.txt && cat note.txt'")).toBe(
      "printf hi > note.txt && cat note.txt",
    );
    expect(shownCommand(`/bin/zsh -lc 'echo '"'"'quoted'"'"''`)).toBe("echo 'quoted'");
    expect(shownCommand("bash -c ls")).toBe("ls");
    expect(shownCommand('bash -lc "echo \\"a\\""')).toBe('echo "a"');
    expect(shownCommand("bash -lc 'a' 'b'")).toBe("bash -lc 'a' 'b'");
    expect(shownCommand('bash -lc "echo $HOME"')).toBe('bash -lc "echo $HOME"');
    expect(shownCommand("ls -la")).toBe("ls -la");
  });

  test("originalsFor finds a list's files, a Windows path whichever way it is written", () => {
    const originals = { "C:\\w\\src\\a.ts": "a", "/srv/b.ts": null, "/srv/c.ts": "c" };
    expect(
      originalsFor(originals, ["c:/w/src/a.ts", "/srv/b.ts", "/srv/C.ts", "/srv/d.ts"]),
    ).toEqual({
      "c:/w/src/a.ts": "a",
      "/srv/b.ts": null,
    });
  });

  test("shownCommand drops the PowerShell Codex runs a command in on Windows", () => {
    const ps = String.raw`"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"`;
    expect(shownCommand(`${ps} -Command 'Get-Content README.md | Select-Object -First 1'`)).toBe(
      "Get-Content README.md | Select-Object -First 1",
    );
    expect(shownCommand(`${ps} -Command "Get-Content -LiteralPath 'src/math.ts' -Raw"`)).toBe(
      "Get-Content -LiteralPath 'src/math.ts' -Raw",
    );
    expect(
      shownCommand(
        `${ps} -Command '$p = (Resolve-Path -LiteralPath '"'src/math.ts').Path; "'$c = Get-Content -LiteralPath $p -Raw; Set-Content -LiteralPath $p -Value ('"'// QA check' + \\""'\`r\`n" + $c) -NoNewline'`,
      ),
    ).toBe(
      "$p = (Resolve-Path -LiteralPath 'src/math.ts').Path; $c = Get-Content -LiteralPath $p -Raw; Set-Content -LiteralPath $p -Value ('// QA check' + \"`r`n\" + $c) -NoNewline",
    );
    expect(shownCommand("pwsh.exe -Command 'Get-Date'")).toBe("Get-Date");
    expect(shownCommand(`${ps} -Command 'a' 'b'`)).toBe(`${ps} -Command 'a' 'b'`);
    expect(shownCommand(`${ps} -File run.ps1`)).toBe(`${ps} -File run.ps1`);
  });

  test("shellName names the shell Codex runs a command in", () => {
    const ps = String.raw`"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"`;
    expect(shellName(`${ps} -Command 'Get-Content README.md'`)).toBe("PowerShell");
    expect(shellName("pwsh.exe -Command 'Get-Date'")).toBe("PowerShell");
    expect(shellName(`${ps} -Command 'a' 'b'`)).toBe("PowerShell");
    expect(shellName("/bin/bash -lc 'ls'")).toBe("Bash");
    expect(shellName("/bin/zsh -lc 'ls'")).toBe("Bash");
    expect(shellName("sh -c ls")).toBe("Bash");
    expect(shellName("ls -la")).toBe("Shell");
    expect(shellName(`${ps} -File run.ps1`)).toBe("Shell");
    expect(shellName("")).toBe("Shell");
  });

  test("a command's row and approval name its shell, and draw as Bash rows do", () => {
    const ps = String.raw`"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"`;
    const command = {
      type: "commandExecution",
      id: "c9",
      command: `${ps} -Command 'Remove-Item x'`,
      cwd: "C:\\w",
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    };
    const asked = run([
      ...started(),
      ...sendTurn("remove x"),
      note("item/started", { threadId: T, turnId: "turn_1", item: command }),
      out({
        id: 0,
        method: "item/commandExecution/requestApproval",
        params: { threadId: T, turnId: "turn_1", itemId: "c9", command: command.command },
      }),
    ]);
    expect(asked.tools.c9).toMatchObject({
      name: "Bash",
      displayName: "PowerShell",
      input: { command: "Remove-Item x" },
    });
    expect(asked.permissions[0]).toMatchObject({ toolName: "Bash", displayName: "PowerShell" });
  });

  test("hunksOf reads unified diffs and whole files", () => {
    expect(hunksOf("@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -9 +9 @@\n-x\n", "update")).toEqual([
      { lines: [" a", "-b", "+c"] },
      { lines: ["-x"] },
    ]);
    expect(hunksOf("@@ -1 +1 @@\n-hi\n\\ No newline at end of file\n+hello\n", "update")).toEqual([
      { lines: ["-hi", "+hello"] },
    ]);
    expect(hunksOf("gone\n", "delete")).toEqual([{ lines: ["-gone"] }]);
    expect(hunksOf("", "add")).toEqual([]);
  });
});

describe("codex commands' answers", () => {
  test("a fork's thread comes with the turns it copied", () => {
    const model = run([
      sys({ event: "start", pid: 1 }),
      inn({ id: "app-f", method: "thread/fork", params: { threadId: T, cwd: "/w" } }),
      out({
        id: "app-f",
        result: {
          thread: {
            id: "thr_2",
            name: null,
            turns: [
              {
                id: "turn_1",
                items: [
                  { type: "userMessage", id: "u1", content: [{ type: "text", text: "hi" }] },
                  { type: "agentMessage", id: "m1", text: "hello" },
                ],
              },
            ],
          },
          model: "gpt-6",
          cwd: "/w",
        },
      }),
    ]);
    expect(model.threadId).toBe("thr_2");
    expect(model.items.map((i) => i.kind)).toEqual(["user", "assistant"]);
  });

  test("a review is told as it starts, and its findings once, as Codex's message", () => {
    const model = run([
      ...started(),
      note("item/started", {
        threadId: T,
        turnId: "turn_r",
        item: { type: "enteredReviewMode", id: "rv1", review: "current changes" },
      }),
      note("item/completed", {
        threadId: T,
        turnId: "turn_r",
        item: { type: "enteredReviewMode", id: "rv1", review: "current changes" },
      }),
      note("item/completed", {
        threadId: T,
        turnId: "turn_r",
        item: { type: "exitedReviewMode", id: "rv2", review: "No issues found." },
      }),
      note("item/completed", {
        threadId: T,
        turnId: "turn_r",
        item: { type: "agentMessage", id: "m1", text: "No issues found." },
      }),
    ]);
    expect(model.items.filter((i) => i.kind === "notice")).toEqual([
      expect.objectContaining({ code: "review", detail: "current changes" }),
    ]);
    const texts = model.items.flatMap((i) =>
      i.kind === "assistant" ? i.blocks.filter((b) => b.type === "text") : [],
    );
    expect(texts).toEqual([expect.objectContaining({ text: "No issues found." })]);
  });

  const reviewStart = (turnId: string): ChatLine[] => [
    note("item/completed", {
      threadId: T,
      turnId,
      item: { type: "enteredReviewMode", id: "rv1", review: "current changes" },
    }),
    note("item/completed", {
      threadId: T,
      turnId,
      item: {
        type: "userMessage",
        id: "ru1",
        content: [
          {
            type: "text",
            text: "Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings.",
            text_elements: [],
          },
        ],
      },
    }),
  ];

  test("the instructions a review starts with are not shown as the user's", () => {
    const model = run([...started(), ...sendTurn("hi"), ...reviewStart("turn_r")]);
    const users = model.items.filter((i): i is UserItem => i.kind === "user");
    expect(users.map((u) => u.text)).toEqual(["hi"]);
    expect(model.items.filter((i) => i.kind === "notice")).toEqual([
      expect.objectContaining({ code: "review", detail: "current changes" }),
    ]);
  });

  test("nor when the thread is read again, its other messages kept", () => {
    const user = (id: string, text: string) => ({
      type: "userMessage",
      id,
      content: [{ type: "text", text }],
    });
    const model = run([
      sys({ event: "start", pid: 1 }),
      inn({ id: "app-r", method: "thread/resume", params: { threadId: T } }),
      out({
        id: "app-r",
        result: {
          thread: {
            id: T,
            name: null,
            turns: [
              {
                id: "turn_1",
                items: [user("u1", "hi"), { type: "agentMessage", id: "m1", text: "hello" }],
              },
              {
                id: "turn_r",
                items: [
                  user("ru1", "Review the current code changes and provide prioritized findings."),
                  { type: "enteredReviewMode", id: "rv1", review: "current changes" },
                  { type: "exitedReviewMode", id: "rv2", review: "No issues found." },
                  { type: "agentMessage", id: "m2", text: "No issues found." },
                ],
              },
              { id: "turn_3", items: [user("u3", "thanks")] },
            ],
          },
          model: "gpt-6",
          cwd: "/w",
        },
      }),
    ]);
    const users = model.items.filter((i): i is UserItem => i.kind === "user");
    expect(users.map((u) => u.text)).toEqual(["hi", "thanks"]);
  });

  test("/init reads as the command typed, not the prompt it sends", () => {
    expect(shownUserText(CODEX_INIT_PROMPT)).toBe("/init");
    expect(shownUserText(`${CODEX_INIT_PROMPT}\n`)).toBe("/init");
    expect(shownUserText("Generate a file named AGENTS.md")).toBe(
      "Generate a file named AGENTS.md",
    );
    const live = run([...started(), ...sendTurn(CODEX_INIT_PROMPT)]);
    expect(live.items.filter((i): i is UserItem => i.kind === "user").map((u) => u.text)).toEqual([
      "/init",
    ]);
    const resumed = run([
      sys({ event: "start", pid: 1 }),
      inn({ id: "app-r", method: "thread/resume", params: { threadId: T } }),
      out({
        id: "app-r",
        result: {
          thread: {
            id: T,
            name: null,
            turns: [
              {
                id: "turn_1",
                items: [
                  {
                    type: "userMessage",
                    id: "u1",
                    content: [{ type: "text", text: CODEX_INIT_PROMPT }],
                  },
                ],
              },
            ],
          },
          model: "gpt-6",
          cwd: "/w",
        },
      }),
    ]);
    expect(
      resumed.items.filter((i): i is UserItem => i.kind === "user").map((u) => u.text),
    ).toEqual(["/init"]);
  });
});

describe("another thread in the same tab", () => {
  test("starts empty but for the program's and the account's", () => {
    const prev: CodexModel = {
      ...emptyCodexModel(),
      lastSeq: 42,
      threadId: "t1",
      threadName: "old",
      model: "gpt-x",
      effort: "high",
      permissionMode: "fullAccess",
      version: "0.167.0",
      init: { commands: [], models: [], remoteControl: false },
      account: { type: "chatgpt" },
      signedOut: false,
      rateLimits: { primary: { usedPercent: 1 } },
      items: [{ kind: "notice", key: "n1", code: "compacted" }],
    };
    expect(nextThreadModel(prev)).toEqual({
      ...emptyCodexModel(),
      lastSeq: 42,
      version: "0.167.0",
      init: { commands: [], models: [], remoteControl: false },
      account: { type: "chatgpt" },
      signedOut: false,
      rateLimits: { primary: { usedPercent: 1 } },
    });
  });
});
