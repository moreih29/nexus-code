import { describe, expect, test } from "bun:test";
import { applyLines } from "../../../../../src/renderer/services/chat/claude/stream-model";
import {
  applyCodexLines,
  type CodexModel,
  emptyCodexModel,
} from "../../../../../src/renderer/services/chat/codex/model";
import {
  type ChatLine,
  type ChatModel,
  emptyModel,
} from "../../../../../src/renderer/services/chat/model";

type Said = readonly [dir: ChatLine["dir"], message: unknown];

interface Program {
  opened: Said[];
  asked(text: string): Said[];
  answered(text: string): Said[];
  ended(): Said[];
  failed(why: string): Said[];
  stopped(): Said[];
  compacted(typed?: boolean): Said[];
  goalSet(objective: string): Said[];
  goalMet(objective: string): Said[];
  goalCleared(objective: string): Said[];
  wantsCommand(): Said[];
  read(lines: ChatLine[]): ChatModel;
}

let id = 0;

function claude(): Program {
  const said = (text: string, command?: object): Said => [
    "out",
    {
      type: "assistant",
      parent_tool_use_id: null,
      uuid: `a-${++id}`,
      message: { id: `m-${id}`, role: "assistant", content: [{ type: "text", text }] },
      ...(command ? { local_command_run: command } : {}),
    },
  ];
  const typed = (text: string): Said[] => {
    const uuid = `u-${++id}`;
    const message = { role: "user", content: [{ type: "text", text }] };
    return [
      ["in", { type: "user", uuid, message }],
      ["out", { type: "user", uuid, isReplay: true, parent_tool_use_id: null, message }],
    ];
  };
  const result = (over: object = {}): Said => [
    "out",
    { type: "result", subtype: "success", ...over },
  ];
  return {
    opened: [["sys", { event: "start" }]],
    asked: typed,
    answered: (text) => [said(text)],
    ended: () => [result()],
    failed: (why) => [result({ is_error: true, result: why })],
    stopped: () => [
      [
        "out",
        {
          type: "user",
          parent_tool_use_id: null,
          message: { content: [{ type: "text", text: "[Request interrupted by user]" }] },
        },
      ],
      result({ subtype: "error_during_execution", terminal_reason: "aborted_streaming" }),
    ],
    compacted: (own) => [
      ...(own ? typed("/compact") : []),
      ["out", { type: "system", subtype: "compact_boundary" }],
      ...(own ? [result()] : []),
    ],
    goalSet: (goal) => [
      ...typed(`/goal ${goal}`),
      said(`Goal set: ${goal}`, { command: "goal", args: goal }),
    ],
    goalMet: (condition) => [["out", { type: "goal_status", met: true, condition }]],
    goalCleared: (goal) => [
      ...typed("/goal clear"),
      said(`Goal cleared: ${goal}`, { command: "goal", args: "clear" }),
      result(),
    ],
    wantsCommand: () => [
      [
        "out",
        {
          type: "control_request",
          request_id: "p1",
          request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
        },
      ],
    ],
    read: (lines) => applyLines(emptyModel(), lines, 1_000),
  };
}

function codex(): Program {
  const threadId = "t";
  let turnId = "";
  const ask = (method: string, params: object, result: object): Said[] => {
    const rpc = ++id;
    return [
      ["in", { id: rpc, method, params: { threadId, ...params } }],
      ["out", { id: rpc, result }],
    ];
  };
  const note = (method: string, params: object): Said => [
    "out",
    { method, params: { threadId, turnId, ...params } },
  ];
  const end = (status: string, over: object = {}): Said =>
    note("turn/completed", { turn: { id: turnId, status, items: [], ...over } });
  const goal = (objective: string, status = "active") => ({
    objective,
    status,
    createdAt: 1,
    updatedAt: 1,
  });
  return {
    opened: [["sys", { event: "start" }], ...ask("thread/start", {}, { thread: { id: threadId } })],
    asked: (text) => {
      turnId = `turn-${++id}`;
      const clientUserMessageId = `c-${id}`;
      const input = [{ type: "text", text }];
      return [
        ...ask("turn/start", { clientUserMessageId, input }, { turn: { id: turnId } }),
        note("turn/started", { turn: { id: turnId } }),
        note("item/completed", {
          item: {
            type: "userMessage",
            id: `i-${id}`,
            clientId: clientUserMessageId,
            clientUserMessageId,
            content: input,
          },
        }),
      ];
    },
    answered: (text) => [
      note("item/completed", { item: { type: "agentMessage", id: `i-${++id}`, text } }),
    ],
    ended: () => [end("completed")],
    failed: (message) => [
      note("error", { error: { message }, willRetry: false }),
      end("failed", { error: { message } }),
    ],
    stopped: () => [end("interrupted")],
    compacted: (own) => {
      const item = { type: "contextCompaction", id: `i-${++id}` };
      if (own) turnId = `turn-${++id}`;
      return [
        ...(own ? ask("thread/compact/start", {}, {}) : []),
        ...(own ? [note("turn/started", { turn: { id: turnId } })] : []),
        note("item/completed", { item }),
        note("thread/compacted", {}),
        ...(own ? [end("completed")] : []),
      ];
    },
    goalSet: (objective) => {
      const told = { goal: goal(objective) };
      turnId = `turn-${++id}`;
      return [
        ...ask("thread/goal/set", { objective, status: "active" }, told),
        note("thread/goal/updated", told),
        note("turn/started", { turn: { id: turnId } }),
      ];
    },
    goalMet: (objective) => [note("thread/goal/updated", { goal: goal(objective, "complete") })],
    goalCleared: () => [
      ...ask("thread/goal/clear", {}, { cleared: true }),
      note("thread/goal/cleared", {}),
    ],
    wantsCommand: () => [
      [
        "out",
        {
          id: 9_000,
          method: "item/commandExecution/requestApproval",
          params: { threadId, turnId, itemId: "x", command: "ls", cwd: "/w" },
        },
      ],
    ],
    read: (lines) => applyCodexLines(emptyCodexModel(), lines, 1_000) as CodexModel,
  };
}

function shown(program: Program, scene: (p: Program) => Said[]) {
  const lines = [...program.opened, ...scene(program)].map(
    ([dir, message], i): ChatLine => ({ seq: i + 1, dir, message, at: 1_000 + i }),
  );
  const model = program.read(lines);
  return {
    items: model.items.map((item) => {
      if (item.kind === "notice") return `[${item.code}] ${item.detail ?? ""}`.trim();
      if (item.kind === "user") return `${item.state} user: ${item.text}`;
      if (item.kind !== "assistant") return item.kind;
      return item.blocks.map((block) => (block.type === "text" ? block.text : block.type)).join();
    }),
    running: model.running,
    process: model.process,
    asks: model.permissions.map((ask) => ask.toolName),
    ended: model.lastResult && {
      outcome: model.lastResult.outcome,
      error: model.lastResult.error,
    },
    userError: model.items.flatMap((item) =>
      item.kind === "user" && item.turnResult?.error ? [item.turnResult.error] : [],
    ),
  };
}

const SCENES: Record<string, (p: Program) => Said[]> = {
  "a question and its answer": (p) => [...p.asked("hi"), ...p.answered("hello"), ...p.ended()],
  "a turn still running": (p) => [...p.asked("hi"), ...p.answered("let me look")],
  "a turn that failed": (p) => [...p.asked("hi"), ...p.failed("no credit")],
  "a turn the user stopped": (p) => [...p.asked("hi"), ...p.answered("well"), ...p.stopped()],
  "a turn after a failed one": (p) => [
    ...p.asked("hi"),
    ...p.failed("no credit"),
    ...p.asked("again"),
    ...p.answered("hello"),
    ...p.ended(),
  ],
  "compacting by itself in a turn": (p) => [
    ...p.asked("hi"),
    ...p.compacted(),
    ...p.answered("hello"),
    ...p.ended(),
  ],
  "compacting as asked": (p) => p.compacted(true),
  "a goal set and met": (p) => [
    ...p.goalSet("tests pass"),
    ...p.answered("fixed"),
    ...p.goalMet("tests pass"),
    ...p.ended(),
  ],
  "a goal cleared": (p) => [
    ...p.goalSet("tests pass"),
    ...p.answered("fixed"),
    ...p.ended(),
    ...p.goalCleared("tests pass"),
  ],
  "a command that waits for permission": (p) => [...p.asked("hi"), ...p.wantsCommand()],
  "a program that exits in a turn": (p) => [
    ...p.asked("hi"),
    ["sys", { event: "exit", code: 1, stderrTail: "boom" }],
  ],
  "a program started again": (p) => [
    ...p.asked("hi"),
    ["sys", { event: "exit", code: 1 }],
    ["sys", { event: "start" }],
  ],
};

describe("Claude and Codex show the same thing", () => {
  for (const [name, scene] of Object.entries(SCENES)) {
    test(name, () => expect(shown(codex(), scene)).toEqual(shown(claude(), scene)));
  }
});
