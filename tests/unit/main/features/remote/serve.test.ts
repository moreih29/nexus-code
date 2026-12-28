import { describe, expect, jest, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import {
  ChatPeekSchema,
  MAX_AGENT_DESCRIPTION,
  MAX_LISTED_NOTES,
  MAX_PEEK_BYTES,
  MAX_SESSION_AGENTS,
  RPC_METHODS,
  RpcErrorCode,
  SessionsUpdateSchema,
} from "../../../../../packages/remote-protocol/src";
import {
  CrossWorkspaceConsent,
  consentArgsForChange,
} from "../../../../../src/main/features/cli/consent";
import { ConsentPrompts } from "../../../../../src/main/features/cli/consent-prompts";
import type { CliServices, PendingConsent } from "../../../../../src/main/features/cli/context";
import type { FsProvider } from "../../../../../src/main/features/fs/bridge/provider";
import { AgentGate } from "../../../../../src/main/features/remote/agent-gate";
import type { RemoteRepository } from "../../../../../src/main/features/remote/git";
import {
  looksLike,
  MAX_PHOTOS_PER_MINUTE,
  PhotoQuota,
  type RemoteNotes,
} from "../../../../../src/main/features/remote/notes";
import { MAX_MESSAGE_BYTES, RpcFailure } from "../../../../../src/main/features/remote/room";
import {
  chatFileSuggestions,
  chatRun,
  chatRuns,
  listSessions,
  servesWith,
  serveWith,
  sessionAgents,
  stopChatRun,
} from "../../../../../src/main/features/remote/serve";
import { snapshotSessions } from "../../../../../src/main/features/remote/serving/sessions";
import { SessionWatches } from "../../../../../src/main/features/remote/session-watches";
import type { AgentRun } from "../../../../../src/shared/claude/activity";
import type { CliConsentAnswer } from "../../../../../src/shared/cli/ui";
import { withSessionsSnapshot } from "../../../../helpers/sessions-snapshot";

function services(pending: PendingConsent[] = []): CliServices {
  const workspaces = [
    { id: "w1", name: "app", rootPath: "/src/app" },
    { id: "w2", name: "feat", rootPath: "/src/app-feat", task: { parentId: "w1", branch: "feat" } },
    { id: "w3", name: "closed", rootPath: "/src/closed" },
  ];
  const tabs: Record<string, { id: string; type: string; title: string; unstarted?: true }[]> = {
    w1: [
      { id: "t1", type: "claude", title: "Fix the build" },
      { id: "t2", type: "terminal", title: "zsh" },
      { id: "t3", type: "editor", title: "a.ts" },
      { id: "t5", type: "terminal", title: "bash" },
    ],
    w2: [
      { id: "t4", type: "codex", title: "Review" },
      { id: "t6", type: "terminal", title: "Terminal", unstarted: true },
    ],
  };
  return {
    clock: { now: () => 1000, sleep: async () => {} },
    listWorkspaces: () => workspaces,
    claudeAsks: (_w: string, tab: string) =>
      tab === "t2" ? [{ id: "h1", tool: "Bash", target: "rm -rf dist", always: [], since: 5 }] : [],
    claudeStatus: (_w: string, tab: string) =>
      tab === "t2" ? { status: "permissionPending", message: "Allow rm?", since: 5 } : null,
    activity: () => null,
    claudeAgents: { list: () => [], stop: async () => false },
    consents: {
      list: () => pending,
      listResolutions: () => [],
      answer: async (id: string) => {
        const at = pending.findIndex((p) => p.id === id);
        if (at >= 0) pending.splice(at, 1);
        return at >= 0;
      },
    },
    ui: withSessionsSnapshot(async (op: string, args: { workspaceId: string; tabId?: string }) => {
      if (op === "sessions.results") return { unread: {} };
      if (op === "tabs.list") {
        return { tabs: tabs[args.workspaceId] ?? [] };
      }
      if (args.tabId === "t1") {
        return {
          agent: "claude",
          state: "asking",
          message: "May I run\n  bun test?",
          since: 10,
          profile: "work",
          request: { id: "r1", tool: "Bash", input: "bun test" },
          waiting: { kind: "permission", text: "Bash bun\ntest" },
        };
      }
      return { agent: "codex", state: "working", since: 20 };
    }),
  } as unknown as CliServices;
}

function agentRun(over: Partial<AgentRun>): AgentRun {
  return {
    id: "a1",
    kind: "subagent",
    start: 100,
    state: "running",
    tools: [],
    toolCount: 0,
    failedCount: 0,
    ...over,
  };
}

test("a peer editing a task's workspace instructions asks for and changes the parent layer", async () => {
  const calls: [string, unknown][] = [];
  const base = services();
  const s = {
    ...base,
    ui: async (op: string, args: unknown) => {
      calls.push([op, args]);
      return op === "consent.ask" ? { answer: "once" } : {};
    },
  } as CliServices;
  const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => "ask" }) });

  await expect(
    serve({
      from: "d",
      method: "settings.instructions.set",
      params: {
        workspaceId: "w2",
        layer: "workspace",
        text: "",
        from: { kind: "tab", workspaceId: "other-workspace", tabId: "other-tab" },
      },
    }),
  ).resolves.toEqual({});
  expect(calls).toEqual([
    [
      "consent.ask",
      expect.objectContaining({
        toWorkspaceId: "w1",
        change: expect.objectContaining({
          kind: "instructionsEdit",
          instructionEdit: { layer: { kind: "workspace", name: "app" }, clear: true },
        }),
      }),
    ],
    ["settings.instructions.set", { scope: { kind: "workspace", id: "w1" }, text: "" }],
  ]);
});

test("an agent's file is held without asking, and the message that uses it asks once, listing it", async () => {
  const asked: unknown[] = [];
  const base = services();
  const s = {
    ...base,
    ui: async (op: string, args: unknown) => {
      if (op === "consent.ask") {
        asked.push(args);
        return { answer: "deny" };
      }
      return base.ui(op as never, args as never);
    },
  } as CliServices;
  const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => "ask" }) });
  const from = { kind: "tab" as const, workspaceId: "other-workspace", tabId: "other-tab" };
  const { uploadId } = (await serve({
    from: "d",
    method: "chat.upload.begin",
    params: { workspaceId: "w1", tabId: "t1", name: "plan.md", size: 6, from },
  })) as { uploadId: string };
  await serve({
    from: "d",
    method: "chat.upload.chunk",
    params: { uploadId, offset: 0, data: Buffer.from("# Plan").toString("base64") },
  });
  const { attachmentId } = (await serve({
    from: "d",
    method: "chat.upload.end",
    params: { uploadId },
  })) as { attachmentId: string };
  expect(asked).toEqual([]);
  await expect(
    serve({
      from: "d",
      method: "chat.send",
      params: {
        workspaceId: "w1",
        tabId: "t1",
        text: "see this",
        attachments: [attachmentId],
        from,
      },
    }),
  ).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
  expect(asked).toEqual([
    expect.objectContaining({
      change: expect.objectContaining({ kind: "chatInput", body: "see this\n\n[plan.md]" }),
    }),
  ]);
});

describe("an agent's request whose device waits for the user", () => {
  const edit = {
    from: "d",
    method: "settings.instructions.set" as const,
    params: {
      workspaceId: "w2",
      layer: "workspace" as const,
      text: "",
      from: { kind: "tab" as const, workspaceId: "other-workspace", tabId: "other-tab" },
    },
  };

  function serving(answer: (signal?: AbortSignal) => Promise<string>) {
    const calls: string[] = [];
    const asks: { timeoutMs: number | undefined; bridge: number | undefined }[] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string) => {
        calls.push(op);
        return {};
      },
      consents: {
        ...base.consents,
        ask: async (
          args: { timeoutMs?: number },
          bridgeTimeoutMs?: number,
          signal?: AbortSignal,
        ) => {
          calls.push("consent.ask");
          asks.push({ timeoutMs: args.timeoutMs, bridge: bridgeTimeoutMs });
          return { answer: await answer(signal) };
        },
      },
    } as unknown as CliServices;
    const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => "ask" }) });
    return { serve, calls, asks };
  }

  test("asks with no time limit, and the user's answer goes as given", async () => {
    const { serve, calls, asks } = serving(async () => "once");
    const controller = new AbortController();
    await expect(serve({ ...edit, waits: true, signal: controller.signal })).resolves.toEqual({});
    expect(asks).toEqual([{ timeoutMs: undefined, bridge: Number.POSITIVE_INFINITY }]);
    expect(calls).toEqual(["consent.ask", "settings.instructions.set"]);
  });

  test("the device gone while the user is asked: the prompt closes, nothing is changed", async () => {
    const controller = new AbortController();
    const { serve, calls } = serving(
      (signal) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const served = serve({ ...edit, waits: true, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort(
      new RpcFailure(RpcErrorCode.Unavailable, "the requesting device left the room"),
    );
    await expect(served).rejects.toMatchObject({
      code: RpcErrorCode.Unavailable,
      message: "the requesting device left the room",
    });
    expect(calls).toEqual(["consent.ask"]);
  });

  test("allowed after the device called it off: nothing is changed", async () => {
    const controller = new AbortController();
    const { serve, calls } = serving(async () => {
      controller.abort(
        new RpcFailure(RpcErrorCode.Unavailable, "the requesting device called it off"),
      );
      return "once";
    });
    await expect(serve({ ...edit, waits: true, signal: controller.signal })).rejects.toMatchObject({
      message: "the requesting device called it off",
    });
    expect(calls).toEqual(["consent.ask"]);
  });
});

test("profile usage follows the receiving device's agent read policy, and people read it too", async () => {
  const calls: [string, unknown][] = [];
  const s = {
    ...services(),
    ui: async (op: string, args: unknown) => {
      calls.push([op, args]);
      return { profiles: [] };
    },
  } as CliServices;
  let policy: "ask" | "deny" = "ask";
  const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => policy }) });
  const params = { agent: "claude", workspaceId: "w1", profile: "Work" };
  const from = { workspaceId: "other-workspace", tabId: "other-tab", kind: "tab" };
  const request = { from: "d", method: "profiles.usage" as const, params };
  expect(servesWith(false, false, true)).toContain("profiles.usage");
  expect(servesWith(false)).toContain("profiles.usage.people");
  expect(servesWith(false)).toContain("notes.write");
  expect(servesWith(false)).toContain("notes.audio");
  expect(servesWith(false)).toContain("notes.delete");
  await expect(serve(request)).resolves.toEqual({ profiles: [] });
  await expect(serve({ ...request, params: { ...params, from } })).resolves.toEqual({
    profiles: [],
  });
  policy = "deny";
  await expect(serve({ ...request, params: { ...params, from } })).rejects.toMatchObject({
    code: RpcErrorCode.Forbidden,
  });
  expect(calls).toEqual([
    ["chat.usage", params],
    ["chat.usage", params],
  ]);
});

test("people read profile usage without agents and without the agent policy", async () => {
  const calls: [string, unknown][] = [];
  const usage = {
    profiles: [
      {
        id: "p1",
        name: "Work",
        agent: "claude",
        status: "fresh",
        fetchedAt: 10,
        limits: [{ kind: "five_hour", percent: 12, resetsAt: 99, fetchedAt: 10, stale: false }],
      },
    ],
  };
  const s = {
    ...services(),
    ui: async (op: string, args: unknown) => {
      calls.push([op, args]);
      return usage;
    },
  } as CliServices;
  const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => "deny" }) });
  const result = await serve({
    from: "phone",
    method: "profiles.usage",
    params: { agent: "claude", refresh: true },
  });
  expect(result).toEqual(usage);
  expect(RPC_METHODS["profiles.usage"].result.parse(result)).toEqual(usage);
  expect(calls).toEqual([["chat.usage", { agent: "claude", refresh: true }]]);
  await expect(
    serveWith(() => s)({
      from: "phone",
      method: "profiles.usage",
      params: { workspaceId: "nope" },
    }),
  ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
});

describe("the sessions list's renderer deadline", () => {
  test("a renderer that does not answer leaves every workspace incomplete at the deadline, the consent prompt usable", async () => {
    const pending: PendingConsent[] = [
      {
        id: "consent",
        at: 0,
        expiresAt: Date.now() + 60_000,
        request: {
          id: "consent",
          timeoutMs: 60_000,
          fromWorkspaceId: "w3",
          fromTabId: "gone",
          toWorkspaceId: "w1",
          change: { kind: "terminalNew" },
        },
      },
    ];
    const base = services(pending);
    const reads: { op: string; timeoutMs: number }[] = [];
    const s = {
      ...base,
      ui: async (op: string, _args: unknown, timeoutMs: number) => {
        reads.push({ op, timeoutMs });
        return new Promise(() => {});
      },
    } as unknown as CliServices;
    jest.useFakeTimers();
    try {
      let answered = false;
      const response = serveWith(() => s)({ method: "sessions.list", params: {}, from: "phone" });
      void response.then(() => {
        answered = true;
      });
      await flush();
      expect(reads).toEqual([{ op: "sessions.snapshot", timeoutMs: 2_000 }]);
      jest.advanceTimersByTime(1_999);
      await flush();
      expect(answered).toBe(false);
      jest.advanceTimersByTime(1);
      await flush();
      expect(await response).toMatchObject({
        workspaces: [{ id: "w1" }, { id: "w2" }, { id: "w3" }],
        sessions: [],
        incompleteWorkspaces: ["w1", "w2", "w3"],
        consents: [{ id: "consent", from: { workspaceName: "closed", tabId: "gone" } }],
      });
      expect(reads).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test("one request reads every workspace and chat, however many", async () => {
    const base = services();
    const tabs = Array.from({ length: 96 }, (_, i) => ({
      id: `chat-${i}`,
      type: "codex",
      title: "Chat",
      ...(i < 2 ? { chat: { state: "idle" } } : {}),
    }));
    const reads: unknown[] = [];
    const s = {
      ...base,
      ui: async (op: string, args: unknown) => {
        reads.push([op, args]);
        return { workspaces: [{ tabs }, { tabs: [] }, { tabs: [] }], unread: {} };
      },
    } as unknown as CliServices;
    const { list, incompleteWorkspaces } = await snapshotSessions(s, undefined);
    expect(reads).toEqual([["sessions.snapshot", { workspaceIds: ["w1", "w2", "w3"] }]]);
    expect(list.sessions.map((row) => row.tabId)).toEqual(["chat-0", "chat-1"]);
    expect(incompleteWorkspaces).toEqual(new Set(["w1"]));
  });

  test("marks a workspace not read, then one with a chat not read, as incomplete", async () => {
    const workspaces = Array.from({ length: 4 }, (_, i) => ({
      id: `w${i + 1}`,
      name: "app",
      rootPath: "/app",
    }));
    const s = {
      ...services(),
      listWorkspaces: () => workspaces,
      ui: async () => ({
        workspaces: [
          { tabs: [{ id: "chat", type: "codex", title: "Chat" }] },
          {},
          { tabs: [] },
          { tabs: [{ id: "read", type: "codex", title: "Read", chat: { state: "working" } }] },
        ],
      }),
    } as unknown as CliServices;
    const { list, incompleteWorkspaces } = await snapshotSessions(s, undefined);
    expect([...incompleteWorkspaces]).toEqual(["w2", "w1"]);
    expect(list.sessions).toMatchObject([{ workspaceId: "w4", tabId: "read", state: "running" }]);
    expect(SessionsUpdateSchema.parse({ ...list, watchId: "watch" }).incompleteWorkspaces).toEqual([
      "w2",
      "w1",
    ]);
  });
});

describe("a session's agents, as its row lists them", () => {
  test("only those that still run, each on a line", () => {
    const agents = sessionAgents([
      agentRun({ id: "s1", type: "Explore", description: "Find the\n  config loader" }),
      agentRun({ id: "s2", state: "permissionPending", type: "general-purpose" }),
      agentRun({
        id: "p1",
        kind: "print",
        program: "codex",
        prompt: "Review the diff\nand say what breaks",
        tools: [{ id: "t", name: "Bash", start: 1 }],
        toolCount: 1,
      }),
      agentRun({ id: "done", end: 200, state: "completed", answer: "ok" }),
    ]);
    expect(agents).toEqual([
      {
        id: "s1",
        kind: "subagent",
        type: "Explore",
        description: "Find the config loader",
        state: "running",
        start: 100,
      },
      {
        id: "s2",
        kind: "subagent",
        type: "general-purpose",
        state: "permissionPending",
        start: 100,
      },
      {
        id: "p1",
        kind: "print",
        program: "codex",
        description: "Review the diff and say what breaks",
        state: "running",
        start: 100,
      },
    ]);
  });

  test("at most MAX_SESSION_AGENTS, a description cut to MAX_AGENT_DESCRIPTION, none when none run", () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      agentRun({ id: `s${i}`, description: "x".repeat(300) }),
    );
    const agents = sessionAgents(many) ?? [];
    expect(agents.length).toBe(MAX_SESSION_AGENTS);
    expect(agents[0]?.description?.length).toBe(MAX_AGENT_DESCRIPTION);
    expect(agents[0]?.description?.endsWith("…")).toBe(true);
    expect(sessionAgents([agentRun({ end: 5, state: "stopped" })])).toBeUndefined();
    expect(sessionAgents([])).toBeUndefined();
  });

  test("a chat's and a terminal's entries carry them; one with none has no field", async () => {
    const base = services();
    const s = {
      ...base,
      claudeAgents: {
        list: (_w: string, tab: string) =>
          tab === "t1" || tab === "t2" ? [agentRun({ id: `${tab}-agent`, type: "Explore" })] : [],
        stop: async () => false,
      },
    } as unknown as CliServices;
    const list = await listSessions(s);
    const of = (tabId: string) => list.sessions.find((x) => x.tabId === tabId);
    expect(of("t1")?.agents?.map((a) => a.id)).toEqual(["t1-agent"]);
    expect(of("t2")?.agents?.map((a) => a.id)).toEqual(["t2-agent"]);
    expect(of("t4")).not.toHaveProperty("agents");
  });
});

describe("serving a chat's claude -p runs", () => {
  const run = agentRun({
    id: "r1",
    kind: "print",
    prompt: `Summarize the log ${"x".repeat(400)}`,
    sessionId: "sess-1",
    toolCount: 2,
    tools: [
      { id: "u1", name: "Read", target: "a.log", start: 101, end: 102 },
      { id: "u2", name: "Bash", target: "wc -l a.log", start: 103 },
    ],
    messages: [{ at: 102, text: "Reading the log" }],
  });
  const ended = agentRun({
    id: "r0",
    kind: "print",
    program: "codex",
    start: 50,
    end: 90,
    state: "completed",
    answer: "Done.",
  });
  const stops: string[] = [];
  const s = {
    ...services(),
    claudeAgents: {
      list: (_w: string, tab: string) =>
        tab === "t1" ? [agentRun({ id: "s1", type: "Explore" }), run, ended] : [],
      stop: async (_w: string, _t: string, id: string) => {
        stops.push(id);
        return id === "r1";
      },
    },
  } as unknown as CliServices;

  test("lists them as their rows show them: the tool now, what they wrote last, not subagents", async () => {
    const { runs } = await chatRuns(s, { workspaceId: "w1", tabId: "t1" });
    expect(runs.map((r) => r.id)).toEqual(["r1", "r0"]);
    expect(runs[0]).toMatchObject({
      state: "running",
      toolCount: 2,
      sessionId: "sess-1",
      current: "Bash wc -l a.log",
      last: "Reading the log",
    });
    expect(runs[0]?.prompt?.length).toBeLessThanOrEqual(300);
    expect(runs[0]).not.toHaveProperty("tools");
    expect(runs[1]).toMatchObject({ program: "codex", end: 90, last: "Done." });
  });

  test("tells one whole, and none it does not keep", async () => {
    const { run: whole } = await chatRun(s, { workspaceId: "w1", tabId: "t1", runId: "r1" });
    expect(whole.tools?.map((t) => t.name)).toEqual(["Read", "Bash"]);
    expect(whole.messages).toEqual([{ at: 102, text: "Reading the log" }]);
    expect(whole.prompt).toBe(run.prompt);
    await expect(chatRun(s, { workspaceId: "w1", tabId: "t1", runId: "s1" })).rejects.toMatchObject(
      { code: RpcErrorCode.NotFound },
    );
  });

  test("stops one, as its pane's button does", async () => {
    expect(await stopChatRun(s, { workspaceId: "w1", tabId: "t1", runId: "r1" })).toEqual({
      stopped: true,
    });
    expect(await stopChatRun(s, { workspaceId: "w1", tabId: "t1", runId: "r0" })).toEqual({
      stopped: false,
    });
    expect(stops).toEqual(["r1", "r0"]);
  });
});

describe("serving the sessions", () => {
  test("reuses a recent unread map across list and watch failures, then falls back after it expires", async () => {
    const base = services();
    let unread: Record<string, Record<string, number>> | undefined;
    const ui = withSessionsSnapshot((async (op, args) => {
      if (op === "sessions.results") {
        if (!unread) throw new Error("renderer unavailable");
        return { unread };
      }
      if (op === "chat.state") return { state: "idle" };
      return base.ui(op, args);
    }) as CliServices["ui"]);
    const host = {
      ...base,
      ui,
      claudeStatus: (_w: string, tab: string) =>
        tab === "t2" ? { status: "completed" as const, since: 55 } : null,
    };
    const states = async (operation: "sessions.watch" | "sessions.list") => {
      const { list } = await snapshotSessions(host, undefined, undefined, operation);
      return list.sessions
        .filter(({ tabId }) => tabId === "t1" || tabId === "t2")
        .map(({ state }) => state);
    };
    jest.useFakeTimers();
    try {
      expect(await states("sessions.watch")).toEqual(["idle", "new-result"]);
      unread = { w1: { t1: 123 } };
      expect(await states("sessions.list")).toEqual(["new-result", "idle"]);
      unread = undefined;
      jest.advanceTimersByTime(29_999);
      expect(await states("sessions.watch")).toEqual(["new-result", "idle"]);
      jest.advanceTimersByTime(1);
      expect(await states("sessions.watch")).toEqual(["idle", "new-result"]);
      unread = {};
      expect(await states("sessions.watch")).toEqual(["idle", "idle"]);
      unread = undefined;
      expect(await states("sessions.watch")).toEqual(["idle", "idle"]);
    } finally {
      jest.useRealTimers();
    }
  });

  test.each([
    [
      { state: "idle", limitResume: { state: "waiting", at: 123 } },
      { state: "idle", limitWait: { at: 123 } },
    ],
    [
      { state: "asking", waiting: { kind: "permission", text: "May I?" } },
      { state: "needs-you", waiting: { text: "May I?" } },
    ],
  ])("an unread timestamp leaves a blocked chat in its listed state (%j)", async (info, expected) => {
    const base = services();
    const ui = withSessionsSnapshot((async (op, args) => {
      if (op === "sessions.results") return { unread: { w1: { t1: 123 } } };
      if (op === "chat.state" && args.tabId === "t1") return info;
      return base.ui(op, args);
    }) as CliServices["ui"]);
    const list = await listSessions({ ...base, ui });
    expect(list.sessions.find(({ tabId }) => tabId === "t1")).toMatchObject(expected);
  });

  test.each([
    ["unread chat", "idle", { w1: { t1: 123 } }, "t1", { state: "new-result", since: 123 }],
    ["read chat", "idle", {}, "t1", { state: "idle" }],
    ["failed chat", "error", { w1: { t1: 123 } }, "t1", { state: "idle", failed: true }],
    ["read terminal", "idle", {}, "t2", { state: "idle" }],
    ["failed result lookup", "idle", undefined, "t2", { state: "new-result", since: 55 }],
  ] as const)("maps %s", async (_label, state, unread, tabId, expected) => {
    const base = services();
    const ui = withSessionsSnapshot((async (op, args) => {
      if (op === "sessions.results") {
        if (!unread) throw new Error("renderer unavailable");
        return { unread };
      }
      if (op === "chat.state" && args.tabId === "t1") return { state, since: 100 };
      return base.ui(op, args);
    }) as CliServices["ui"]);
    const { sessions } = await listSessions({
      ...base,
      ui,
      claudeStatus: (_w, tab) => (tab === "t2" ? { status: "completed", since: 55 } : null),
    });
    expect(sessions.find((session) => session.tabId === tabId)).toMatchObject(expected);
  });

  test("takes a current person's receipt and refuses agent and stale requests", async () => {
    const ui = jest.fn(async () => ({ marked: 1 }));
    const serve = serveWith(() => ({ ...services(), ui: ui as unknown as CliServices["ui"] }));
    const params = { seen: [{ workspaceId: "w1", tabId: "t1", upTo: 123 }] };
    const request = { from: "phone", method: "sessions.markSeen", params } as const;
    await expect(
      serve({ ...request, params: { ...params, from: { kind: "tab" } } }),
    ).rejects.toMatchObject({
      code: RpcErrorCode.Forbidden,
    });
    await expect(serve({ ...request, isCurrent: () => false })).rejects.toMatchObject({
      code: RpcErrorCode.Unavailable,
    });
    expect(await serve(request)).toEqual({ marked: 1 });
    expect(ui.mock.calls).toEqual([["sessions.markSeen", params]]);
  });

  test("flags a failed chat and terminal hook without changing their session state", async () => {
    const base = services();
    const ui = withSessionsSnapshot((async (op, args) => {
      if (op === "chat.state" && args.tabId === "t1") {
        return { agent: "claude", state: "error", message: "Turn failed", since: 15 };
      }
      return base.ui(op, args);
    }) as CliServices["ui"]);
    const { sessions } = await listSessions({
      ...base,
      ui,
      claudeStatus: (_workspace, tab) => (tab === "t2" ? { status: "error", since: 16 } : null),
    });
    expect(sessions.filter((session) => session.failed)).toMatchObject([
      { tabId: "t1", state: "idle", failed: true },
      { tabId: "t2", state: "idle", failed: true },
    ]);
    expect(sessions.find((session) => session.tabId === "t4")).not.toHaveProperty("failed");
    expect(sessions.find((session) => session.tabId === "t5")).not.toHaveProperty("failed");
  });

  test("uses agent order for the list and broadcasts a reorder-only update to watchers", async () => {
    const base = services();
    const { tabs } = await base.ui("tabs.list", { workspaceId: "w1" });
    const orderReads: unknown[] = [];
    let sidebarOrder = ["t2", "t1", "t5"];
    const ui = withSessionsSnapshot((async (op, args) => {
      if (op === "agentView.reorderSessions") {
        sidebarOrder = (args as { tabIds: string[] }).tabIds;
        return { found: true };
      }
      if (op === "tabs.list" && args.workspaceId === "w1") {
        orderReads.push(args);
        return { tabs: sidebarOrder.flatMap((id) => tabs.filter((tab) => tab.id === id)) };
      }
      if (op === "tabs.list" && args.workspaceId === "w3") return { tabs: [] };
      return base.ui(op, args);
    }) as CliServices["ui"]);
    const s = { ...base, ui };
    const notified: unknown[] = [];
    const watches = new SessionWatches({
      snapshot: async () => {
        const snapshot = await snapshotSessions(s, undefined);
        return { ...snapshot, forDevice: async () => snapshot.list };
      },
      notify: async (to, update) => {
        notified.push([to, update.sessions.map(({ tabId }) => tabId)]);
        return true;
      },
      pollMs: 60_000,
    });
    const serve = serveWith(() => s, { sessions: watches });
    const params = { workspaceId: "w1", tabIds: ["t1", "t2", "t5"] };
    try {
      expect(await listSessions(s)).toMatchObject({
        sessions: [
          { tabId: "t2" },
          { tabId: "t1" },
          { tabId: "t5" },
          { tabId: "t4" },
          { tabId: "t6" },
        ],
      });
      expect(await serve({ from: "phone", method: "sessions.watch", params: {} })).toMatchObject({
        sessions: [
          { tabId: "t2" },
          { tabId: "t1" },
          { tabId: "t5" },
          { tabId: "t4" },
          { tabId: "t6" },
        ],
      });
      await expect(
        serve({
          from: "pc",
          method: "sessions.reorder",
          params: { ...params, workspaceId: "gone" },
        }),
      ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
      expect(await serve({ from: "pc", method: "sessions.reorder", params })).toEqual({});
      await watches.poll();
      expect(orderReads).toEqual(Array(3).fill({ workspaceId: "w1", agentOrder: true }));
      expect(notified).toEqual([["phone", ["t1", "t2", "t5", "t4", "t6"]]]);
    } finally {
      watches.dropAll();
    }
  });
  test("lists the workspaces in the sidebar's order: pinned first, each group by its order, a task after its workspace", async () => {
    const base = services();
    const s = {
      ...base,
      listWorkspaces: () => [
        { id: "a", name: "a", rootPath: "/a", pinned: false, sortOrder: 2, pinnedSortOrder: 0 },
        { id: "b", name: "b", rootPath: "/b", pinned: true, sortOrder: 0, pinnedSortOrder: 2 },
        { id: "c", name: "c", rootPath: "/c", pinned: false, sortOrder: 1, pinnedSortOrder: 0 },
        { id: "d", name: "d", rootPath: "/d", pinned: true, sortOrder: 0, pinnedSortOrder: 1 },
        {
          id: "t",
          name: "t",
          rootPath: "/a-t",
          pinned: false,
          sortOrder: 0,
          pinnedSortOrder: 0,
          task: { parentId: "a", branch: "t" },
        },
      ],
    } as unknown as CliServices;
    const list = await listSessions(s);
    expect(list.workspaces.map((w) => w.id)).toEqual(["d", "b", "c", "a", "t"]);
    expect(list.workspaces.filter((w) => w.pinned).map((w) => w.id)).toEqual(["d", "b"]);
  });

  test("lists the chats and terminals of every workspace, in the app's order", async () => {
    const git = (w: { id: string }) =>
      w.id === "w3" ? undefined : { branch: "feat", ahead: 2, behind: 0, uncommitted: 3 };
    const list = await listSessions(services(), git);
    expect(list.workspaces.map((w) => w.id)).toEqual(["w1", "w2", "w3"]);
    expect(list.workspaces[0]).toEqual({
      id: "w1",
      name: "app",
      path: "/src/app",
      git: { branch: "feat", ahead: 2, behind: 0, uncommitted: 3 },
    });
    expect(list.workspaces[1]).toMatchObject({
      parentId: "w1",
      git: { branch: "feat", ahead: 2, behind: 0, uncommitted: 3 },
    });
    expect(list.sessions).toEqual([
      {
        workspaceId: "w1",
        tabId: "t1",
        kind: "claude",
        title: "Fix the build",
        state: "needs-you",
        since: 10,
        last: "May I run bun test?",
        profile: "work",
        waiting: { kind: "permission", text: "Bash bun test" },
      },
      {
        workspaceId: "w1",
        tabId: "t2",
        kind: "terminal",
        title: "zsh",
        state: "needs-you",
        since: 5,
        last: "Allow rm?",
        agent: "claude",
        waiting: {
          kind: "permission",
          text: "Bash rm -rf dist",
          requestId: "h1",
          always: false,
          subagent: false,
        },
      },
      { workspaceId: "w1", tabId: "t5", kind: "terminal", title: "bash", state: "idle" },
      {
        workspaceId: "w2",
        tabId: "t4",
        kind: "codex",
        title: "Review",
        state: "running",
        since: 20,
      },
      {
        workspaceId: "w2",
        tabId: "t6",
        kind: "terminal",
        title: "Terminal",
        state: "idle",
        unstarted: true,
      },
    ]);
  });

  test("reports only dead agent terminals as ended and drops dead terminals' activity", async () => {
    const base = services();
    const ui = withSessionsSnapshot((async (op, args) => {
      if (op === "tabs.list" && args.workspaceId === "w1") {
        const { tabs } = await base.ui("tabs.list", { workspaceId: "w1" });
        return {
          tabs: [
            ...tabs.map((tab) => (tab.type === "terminal" ? { ...tab, dead: true } : tab)),
            { id: "t7", type: "terminal", title: "Codex", groupId: "g1", shown: false, dead: true },
          ],
        };
      }
      return base.ui(op, args);
    }) as CliServices["ui"]);
    const { sessions } = await listSessions({
      ...base,
      ui,
      claudeAgents: { ...base.claudeAgents, list: () => [agentRun({})] },
    });
    const terminals = sessions.filter((session) => session.kind === "terminal");
    expect(terminals).toMatchObject([
      { tabId: "t2", state: "ended", agent: "claude" },
      { tabId: "t5", state: "idle", title: "bash" },
      { tabId: "t7", state: "ended", agent: "codex" },
      { tabId: "t6", state: "idle", unstarted: true },
    ]);
    expect(terminals[1]).not.toHaveProperty("agent");
    for (const terminal of terminals.slice(0, 3)) {
      expect(terminal).not.toHaveProperty("waiting");
      expect(terminal).not.toHaveProperty("agents");
    }
  });

  test("a prompt without a time limit is listed as untimed, a timed one is not", async () => {
    const request = {
      fromWorkspaceId: "w1",
      fromTabId: "t2",
      toWorkspaceId: "w2",
      change: { kind: "terminalNew" },
    };
    const pending: PendingConsent[] = [
      { id: "open", at: 1000, request: { ...request, id: "open" } },
      {
        id: "timed",
        at: 1000,
        expiresAt: 91_000,
        request: { ...request, timeoutMs: 90_000, id: "timed" },
      },
    ];
    const listed = (await serveWith(() => services(pending), {
      controls: () => ({ chat: true, terminal: true }),
    })({ from: "phone", method: "sessions.list", params: {} })) as {
      consents: { id: string; untimed?: true }[];
    };
    expect(listed.consents.map(({ id, untimed }) => ({ id, untimed }))).toEqual([
      { id: "open", untimed: true },
      { id: "timed", untimed: undefined },
    ]);
    expect(listed.consents[1]).not.toHaveProperty("untimed");
  });

  test("with the consent prompts waiting on the user, as the device asking may answer them", async () => {
    const pending: PendingConsent[] = [
      {
        id: "c1",
        at: 1000,
        expiresAt: Date.now() + 60_000,
        request: {
          fromWorkspaceId: "w1",
          fromTabId: "t2",
          toWorkspaceId: "w2",
          change: { kind: "terminalNew" },
          timeoutMs: 60_000,
          id: "c1",
        },
      },
    ];
    const serve = (controls: { chat: boolean; terminal: boolean }) =>
      serveWith(() => services(pending), {
        controls: () => controls,
        deviceName: (id) => (id === "phone" ? "iPhone" : undefined),
      });
    const listed = (await serve({ chat: true, terminal: false })({
      from: "phone",
      method: "sessions.list",
      params: {},
    })) as { consents: { id: string; answerable: boolean; from: object }[] };
    expect(listed.consents).toHaveLength(1);
    expect(listed.consents[0]).toMatchObject({
      id: "c1",
      answerable: false,
      from: { workspaceName: "app", name: "zsh" },
    });
    await expect(
      serve({ chat: true, terminal: false })({
        from: "phone",
        method: "consent.answer",
        params: { id: "c1", answer: "once" },
      }),
    ).rejects.toMatchObject({ code: 1002 });
    expect(
      await serve({ chat: true, terminal: true })({
        from: "phone",
        method: "consent.answer",
        params: { id: "c1", answer: "once" },
      }),
    ).toEqual({});
    expect(pending).toEqual([]);
  });

  test("a cross-workspace worktree approval has its actual scopes and reports timeout on the watch", async () => {
    const shown = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<{ answer: CliConsentAnswer }>();
    const prompts = new ConsentPrompts({
      ask: () => {
        shown.resolve();
        return answer.promise;
      },
      settle: async () => false,
    });
    const s = { ...services(), consents: prompts };
    const controls = { chat: true, terminal: true };
    const updates: unknown[] = [];
    const watches = new SessionWatches({
      snapshot: async (from) => {
        const snapshot = await snapshotSessions(s, undefined, undefined, "sessions.watch", from);
        return { ...snapshot, forDevice: () => snapshot.forDevice(controls) };
      },
      notify: async (_to, update) => {
        updates.push(SessionsUpdateSchema.parse(update));
        return true;
      },
      pollMs: 60_000,
    });
    const approvals = new CrossWorkspaceConsent({
      policy: () => "ask",
      preallowed: () => [],
      workspaces: s.listWorkspaces,
      ask: async (request, signal) =>
        (await prompts.ask(consentArgsForChange(request), undefined, signal)).answer,
      chatSession: async () => "conversation",
      sandboxSession: async () => null,
    });
    const request = {
      fromWorkspaceId: "w3",
      fromTabId: "other-tab",
      toWorkspaceId: "w2",
      change: { kind: "tabClose" } as const,
    };
    const check = approvals.check({ ...request, verified: true });
    const once = approvals.check(request);
    const settled = Promise.allSettled([once, check]);
    try {
      await shown.promise;
      const first = await watches.watch("phone");
      const pending = first.consents ?? [];
      expect(pending.map(({ allowScopes }) => allowScopes)).toEqual([
        { once: "once" },
        { once: "once", session: "chat-session" },
      ]);
      for (const consent of pending) {
        expect(consent).toMatchObject({
          kind: "cross-workspace",
          workspaceId: "w2",
          scope: { workspaceName: "app", worktreeName: "feat" },
        });
        expect(consent.expiresAt - consent.at).toBe(120_000);
      }

      answer.resolve({ answer: "timeout" });
      expect(await settled).toMatchObject(
        pending.map(() => ({
          status: "rejected",
          reason: { json: { error: "approval-timeout" } },
        })),
      );
      await watches.poll();
      await watches.poll();
      const resolutions = pending.map(({ id }) => ({ id, reason: "timeout" }));
      expect(updates).toEqual([
        {
          ...first,
          consents: [],
          consentResolutions: resolutions,
        },
      ]);
      const listed = await serveWith(() => s, { controls: () => controls })({
        from: "phone",
        method: "sessions.list",
        params: {},
      });
      expect(listed).toMatchObject({ consents: [], consentResolutions: resolutions });
    } finally {
      watches.dropAll();
    }
  });

  test("is unavailable until the app made its services, and serves nothing else yet", async () => {
    await expect(
      serveWith(() => null)({ from: "d", method: "sessions.list", params: {} }),
    ).rejects.toMatchObject({ code: 1003 });
    await expect(
      serveWith(services)({ from: "d", method: "chat.watch", params: {} }),
    ).rejects.toMatchObject({ code: -32601 });
  });

  test("an agent's read where its user lets agents in, unasked, and none where not", async () => {
    const asked: string[] = [];
    const base = services();
    const s = {
      ...base,
      ui: (op: string, args: unknown) => {
        asked.push(op);
        return base.ui(op as "tabs.list", args as { workspaceId: string });
      },
    } as unknown as CliServices;
    const from = {
      kind: "tab",
      agent: "claude",
      name: "Fix",
      workspaceId: "bw",
      tabId: "bt",
    };
    const read = (policy?: "allow" | "ask" | "deny") =>
      serveWith(
        () => s,
        policy ? { agents: new AgentGate({ policy: () => policy }) } : {},
      )({
        from: "d",
        method: "sessions.list",
        params: { from },
      });
    await expect(read()).rejects.toMatchObject({ code: 1002 });
    await expect(read("deny")).rejects.toMatchObject({ code: 1002 });
    expect(await read("ask")).toHaveProperty("workspaces");
    expect(await read("allow")).toHaveProperty("workspaces");
    expect(asked).not.toContain("consent.ask");
  });
});

describe("serving a chat and a terminal to read", () => {
  function recording(answer: (op: string) => unknown = () => ({ text: "$ ls" })) {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string; tabId?: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args as { workspaceId: string });
        asked.push([op, args]);
        const a = answer(op);
        if (a instanceof Error) throw a;
        return a;
      },
    } as unknown as CliServices;
    return { s, asked };
  }

  test("a window that cannot list its tabs leaves the chat unavailable, not gone", async () => {
    const base = services();
    const s = {
      ...base,
      ui: async (op: string) => {
        if (op === "tabs.list") throw new Error("NexusCode has no window open");
        return {};
      },
    } as unknown as CliServices;
    const serve = serveWith(() => s);
    for (const [method, params] of [
      ["chat.read", { workspaceId: "w1", tabId: "t1" }],
      ["chat.send", { workspaceId: "w1", tabId: "t1", text: "hi" }],
      ["terminal.read", { workspaceId: "w1", tabId: "t2" }],
    ] as const) {
      await expect(serve({ from: "d", method, params })).rejects.toMatchObject({
        code: RpcErrorCode.Unavailable,
        message: "NexusCode has no window open",
        ...(method === "chat.send" ? { data: { outcome: "rejected" } } : {}),
      });
    }
  });

  test("reads a chat's page from the app, as asked", async () => {
    const { s, asked } = recording(() => ({ start: 0, total: 0, items: [] }));
    await serveWith(() => s)({
      from: "d",
      method: "chat.read",
      params: { workspaceId: "w1", tabId: "t1", before: 40, limit: 20 },
    });
    expect(asked).toEqual([
      ["chat.page", { workspaceId: "w1", tabId: "t1", before: 40, limit: 20 }],
    ]);
  });

  test("peeks at a chat's last turns through the app, which opens no tab for it", async () => {
    const peeked = {
      status: { running: false, phase: "idle" },
      turns: [{ user: { text: "Fix it", images: 0 }, reply: "Fixed.", tools: { Edit: 1 } }],
    };
    const { s, asked } = recording(() => peeked);
    const peek = (params: object) => serveWith(() => s)({ from: "d", method: "chat.peek", params });
    expect(await peek({ workspaceId: "w1", tabId: "t1" })).toEqual(peeked);
    expect(await peek({ workspaceId: "w2", tabId: "t4", turns: 5 })).toEqual(peeked);
    expect(asked).toEqual([
      ["chat.peek", { workspaceId: "w1", tabId: "t1" }],
      ["chat.peek", { workspaceId: "w2", tabId: "t4", turns: 5 }],
    ]);
  });

  test("a peek names its chat by workspace and tab alone: what else its params carry is not passed on", async () => {
    const { s, asked } = recording(() => ({ status: { running: false }, turns: [] }));
    await serveWith(() => s)({
      from: "d",
      method: "chat.peek",
      params: {
        workspaceId: "w1",
        tabId: "t1",
        turns: 2,
        threadId: "01a1c494-518d-7651-938d-00031c0ec9fb",
        sessionId: "0b0f8a52-2b8e-4a4f-9d3e-0c4f2f6f6a22",
        codexHome: "/etc",
        configDir: "/etc",
        profileId: "other",
        cursor: "c1",
        agent: "codex",
      },
    });
    expect(asked).toEqual([["chat.peek", { workspaceId: "w1", tabId: "t1", turns: 2 }]]);
  });

  test("a peek is fitted in its budget, whatever the window answered", async () => {
    const turn = {
      user: { text: "가".repeat(5000), images: 0 },
      reply: "나".repeat(9000),
      tools: {},
    };
    const { s } = recording(() => ({
      status: { running: true, phase: "ready", streaming: "다".repeat(5000) },
      turns: [turn, turn, turn],
    }));
    const peek = await serveWith(() => s)({
      from: "d",
      method: "chat.peek",
      params: { workspaceId: "w1", tabId: "t1" },
    });
    expect(Buffer.byteLength(JSON.stringify(peek), "utf8")).toBeLessThanOrEqual(MAX_PEEK_BYTES);
    expect(ChatPeekSchema.safeParse(peek).success).toBe(true);
    expect(peek).toMatchObject({ more: true, turns: [{ reply: `${"나".repeat(1999)}…` }] });
  });

  test("an offline or missing chat is an answer, not a failure; a tab that is not there is not found", async () => {
    for (const unavailable of ["offline", "missing"] as const) {
      const answer = { status: { running: false, phase: "idle" }, turns: [], unavailable };
      const { s } = recording(() => answer);
      expect(
        await serveWith(() => s)({
          from: "d",
          method: "chat.peek",
          params: { workspaceId: "w1", tabId: "t1" },
        }),
      ).toEqual(answer);
    }
    const { s, asked } = recording();
    for (const params of [
      { workspaceId: "nope", tabId: "t1" },
      { workspaceId: "w1", tabId: "nope" },
      { workspaceId: "w1", tabId: "t2" },
    ]) {
      await expect(
        serveWith(() => s)({ from: "d", method: "chat.peek", params }),
      ).rejects.toMatchObject({ code: 1001 });
    }
    expect(asked).toEqual([]);
    const failing = recording(() => new Error("that tab is gone"));
    await expect(
      serveWith(() => failing.s)({
        from: "d",
        method: "chat.peek",
        params: { workspaceId: "w1", tabId: "t1" },
      }),
    ).rejects.toMatchObject({ code: RpcErrorCode.Unavailable, message: "that tab is gone" });
  });

  test("an agent's peek is read where agents are taken, with no prompt, as its chat.read", async () => {
    const from = { kind: "tab", agent: "claude", name: "Lead", workspaceId: "bw", tabId: "bt" };
    const params = { workspaceId: "w1", tabId: "t1", from };
    for (const method of ["chat.peek", "chat.read"] as const) {
      const { s, asked } = recording(() => ({
        status: { running: false },
        turns: [],
        start: 0,
        total: 0,
        items: [],
      }));
      const read = (policy?: "allow" | "ask" | "deny") =>
        serveWith(
          () => s,
          policy ? { agents: new AgentGate({ policy: () => policy }) } : {},
        )({ from: "d", method, params });
      await expect(read()).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
      await expect(read("deny")).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
      expect(asked).toEqual([]);
      await read("ask");
      await read("allow");
      expect(asked.map(([op]) => op)).toEqual(
        method === "chat.peek" ? ["chat.peek", "chat.peek"] : ["chat.page", "chat.page"],
      );
    }
  });

  test("reads the full parent page when Codex child messages alone exceed a frame", async () => {
    const items = Array.from({ length: 200 }, (_, i) => ({
      kind: "shell",
      key: `parent-${i}`,
      command: "pwd",
    }));
    const { s, asked } = recording(() => ({
      start: 0,
      total: items.length,
      status: { agent: "codex" },
      items,
      tools: {},
      tasks: {},
      agentItems: {
        child: [{ blocks: [{ type: "text", text: "x".repeat(MAX_MESSAGE_BYTES) }] }],
      },
    }));
    const page = await serveWith(() => s)({
      from: "d",
      method: "chat.read",
      params: { workspaceId: "w1", tabId: "t1", limit: 200 },
    });
    expect(asked).toHaveLength(1);
    expect(page).toMatchObject({ items, agentItems: {} });
  });

  test("reads a terminal's last 1000 lines unless told", async () => {
    const { s, asked } = recording();
    const read = (params: object) =>
      serveWith(() => s)({ from: "d", method: "terminal.read", params });
    expect(await read({ workspaceId: "w1", tabId: "t2" })).toEqual({ text: "$ ls" });
    await read({ workspaceId: "w1", tabId: "t2", lines: 50 });
    expect(asked.map(([, a]) => (a as { lines: number }).lines)).toEqual([1000, 50]);
    await read({ workspaceId: "w1", tabId: "t2", ansi: true });
    expect(asked.at(-1)?.[1]).toMatchObject({ ansi: true });
  });

  test("a terminal's text too long for a frame: its end, from a line's start", async () => {
    const line = `\x1b[0;31m${"x".repeat(990)}\x1b[0m`;
    const { s } = recording(() => ({ text: Array.from({ length: 1000 }, () => line).join("\n") }));
    const { text } = (await serveWith(() => s)({
      from: "d",
      method: "terminal.read",
      params: { workspaceId: "w1", tabId: "t2", ansi: true },
    })) as { text: string };
    expect(text.length).toBeLessThan(1000 * line.length);
    expect(text.startsWith("\x1b[0;31m")).toBe(true);
  });

  test("the cursor goes up with the lines cut from a text too long; above them, it is not told", async () => {
    const line = `\x1b[0;31m${"x".repeat(990)}\x1b[0m`;
    const all = Array.from({ length: 1000 }, (_, i) => (i === 999 ? "$ ls" : line)).join("\n");
    const read = async (caret: { line: number; column: number }) => {
      const { s } = recording(() => ({ text: all, caret }));
      return (await serveWith(() => s)({
        from: "d",
        method: "terminal.read",
        params: { workspaceId: "w1", tabId: "t2", ansi: true },
      })) as { text: string; caret?: { line: number; column: number } };
    };
    const end = await read({ line: 999, column: 4 });
    const lines = end.text.split("\n");
    expect(end.caret).toEqual({ line: lines.length - 1, column: 4 });
    expect(lines[end.caret?.line ?? -1]).toBe("$ ls");
    expect((await read({ line: 0, column: 0 })).caret).toBeUndefined();
    const { s } = recording(() => ({ text: "$ ls", caret: { line: 0, column: 4 } }));
    expect(
      await serveWith(() => s)({
        from: "d",
        method: "terminal.read",
        params: { workspaceId: "w1", tabId: "t2", ansi: true },
      }),
    ).toEqual({ text: "$ ls", caret: { line: 0, column: 4 } });
  });

  test("a tab that is not there, or not of that kind, is not found", async () => {
    const { s, asked } = recording();
    const serve = serveWith(() => s);
    for (const params of [
      { workspaceId: "nope", tabId: "t1" },
      { workspaceId: "w1", tabId: "nope" },
      { workspaceId: "w1", tabId: "t3" },
      { workspaceId: "w3", tabId: "t1" },
    ]) {
      await expect(serve({ from: "d", method: "chat.read", params })).rejects.toMatchObject({
        code: 1001,
      });
    }
    await expect(
      serve({ from: "d", method: "terminal.read", params: { workspaceId: "w1", tabId: "t1" } }),
    ).rejects.toMatchObject({ code: 1001 });
    expect(asked).toEqual([]);
  });

  test("the app failing to read it is unavailable, saying why", async () => {
    const { s } = recording(() => new Error("that tab is gone"));
    await expect(
      serveWith(() => s)({
        from: "d",
        method: "chat.read",
        params: { workspaceId: "w1", tabId: "t1" },
      }),
    ).rejects.toMatchObject({ code: 1003, message: "that tab is gone" });
  });
});

describe("what this device serves", () => {
  test.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])("advertises receipts with chat control=%s and agents=%s", (control, agents) => {
    expect(servesWith(control, false, agents)).toContain("sessions.markSeen");
  });

  test("its chats' controls only when the user allows them", () => {
    expect(servesWith(true)).toContain("chat.control");
    expect(servesWith(false)).not.toContain("chat.control");
    expect(servesWith(false)).toContain("chat.read");
  });

  test("terminal control only while the user allows it, apart from chat control", () => {
    expect(servesWith(true)).not.toContain("terminal.control");
    expect(servesWith(false, true)).toContain("terminal.control");
    expect(servesWith(false, true)).not.toContain("chat.control");
    expect(servesWith(true, true)).toEqual(
      expect.arrayContaining(["chat.control", "terminal.control"]),
    );
  });

  test("agents' requests unless the user turned them down", () => {
    expect(servesWith(false, false, true)).toContain("agents");
    expect(servesWith(true, true, false)).not.toContain("agents");
  });

  test("adding a workspace only while chat control is allowed", () => {
    expect(servesWith(true)).toContain("workspace.create");
    expect(servesWith(false, true, true)).not.toContain("workspace.create");
  });

  test("how busy a host is, with its files, however the user set the rest", () => {
    for (const set of [servesWith(false), servesWith(true, true, true, true)]) {
      expect(set).toContain("files");
      expect(set).toContain("system.stats");
    }
  });

  test("file grants with its files and chats, however the user set the rest", () => {
    for (const set of [servesWith(false), servesWith(true, true, true, true)]) {
      expect(set).toEqual(expect.arrayContaining(["files", "chat.read", "files.grants"]));
    }
    expect(servesWith(true, true, true, true, false)).not.toContain("files.grants");
  });

  test("a peek at a chat with reading it, however the user set the rest", () => {
    for (const set of [servesWith(false), servesWith(true, true, true, true, false)]) {
      expect(set).toContain("chat.read");
      expect(set).toContain("chat.peek");
    }
  });

  test("no files, writing them or host load where this device cannot read the files", () => {
    const set = servesWith(true, true, true, true, false);
    for (const capability of ["files", "files.write", "system.stats"] as const) {
      expect(set).not.toContain(capability);
    }
    expect(set).toContain("chat.control");
    expect(set).toContain("git");
  });
});

describe("serving how busy a workspace's host is", () => {
  const stats = { cpu: 12.5, memUsed: 4, memTotal: 16 };
  const files = { fs: async () => ({}) as FsProvider, shrink: () => null };
  const agent = { workspaceId: "other-workspace", tabId: "other-tab", kind: "tab" };

  test("to the user, for a workspace that is there", async () => {
    const asked: string[] = [];
    const serve = serveWith(services, {
      files,
      stats: async (workspaceId) => {
        asked.push(workspaceId);
        return workspaceId === "w1" ? stats : null;
      },
    });
    const request = { from: "d", method: "system.stats" as const };
    expect(await serve({ ...request, params: { workspaceId: "w1" } })).toEqual(stats);
    await expect(serve({ ...request, params: { workspaceId: "w2" } })).rejects.toMatchObject({
      code: RpcErrorCode.Unavailable,
    });
    await expect(serve({ ...request, params: { workspaceId: "gone" } })).rejects.toMatchObject({
      code: RpcErrorCode.NotFound,
    });
    expect(asked).toEqual(["w1", "w2"]);
  });

  test("never to an agent, even where agents may act", async () => {
    let asked = 0;
    const serve = serveWith(services, {
      files,
      stats: async () => {
        asked++;
        return stats;
      },
      agents: new AgentGate({ policy: () => "allow" }),
    });
    await expect(
      serve({ from: "d", method: "system.stats", params: { workspaceId: "w1", from: agent } }),
    ).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
    expect(asked).toBe(0);
  });

  test("not where the workspace's files are not served", async () => {
    let asked = 0;
    const serve = serveWith(services, {
      stats: async () => {
        asked++;
        return stats;
      },
    });
    await expect(
      serve({ from: "d", method: "system.stats", params: { workspaceId: "w1" } }),
    ).rejects.toMatchObject({ code: RpcErrorCode.MethodNotFound });
    expect(asked).toBe(0);
  });
});

describe("serving a workspace's notes", () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString("base64");
  function notes(over: Partial<RemoteNotes> = {}) {
    const attached: { workspaceId: string; noteId: string; ext: string; name?: string }[] = [];
    const remote: RemoteNotes = {
      list: async (workspaceId) =>
        workspaceId === "w1"
          ? Array.from({ length: MAX_LISTED_NOTES + 10 }, (_, i) => ({
              id: `n${i}`,
              title: `note ${i}`,
              updatedAt: 1000 - i,
              excerpt: `starts ${i}`,
              ...(i === 0
                ? { counts: { sketches: 0, files: 0, images: 1, todos: 0, todosDone: 0 } }
                : {}),
              ...(i === 1 ? { recording: { recordings: 2, ms: 5000, people: 3 } } : {}),
            }))
          : [],
      attach: async (workspaceId, noteId, _bytes, ext, name) => {
        if (noteId === "gone")
          throw Object.assign(new Error("no note gone"), { code: "not-found" });
        attached.push({ workspaceId, noteId, ext, ...(name ? { name } : {}) });
        return { src: `screens/${name ?? "photo"}.${ext}` };
      },
      recording: () => undefined,
      ...over,
    };
    return { remote, attached };
  }
  const ask = (remote: RemoteNotes, method: "notes.list" | "notes.attach", params: object) =>
    serveWith(() => services(), { notes: remote })({ from: "phone", method, params });

  test("lists a workspace's notes, the last changed first, at most a page, as their computer lists them", async () => {
    const { remote } = notes();
    const listed = (await ask(remote, "notes.list", { workspaceId: "w1" })) as {
      notes: object[];
    };
    expect(listed.notes).toHaveLength(MAX_LISTED_NOTES);
    expect(listed.notes[0]).toEqual({
      id: "n0",
      title: "note 0",
      updatedAt: 1000,
      recordings: 0,
      counts: { sketches: 0, files: 0, images: 1, todos: 0, todosDone: 0 },
      excerpt: "starts 0",
    });
    expect(listed.notes[1]).toEqual({
      id: "n1",
      title: "note 1",
      updatedAt: 999,
      recordings: 2,
      recordingMs: 5000,
      people: 3,
      excerpt: "starts 1",
    });
    await expect(ask(remote, "notes.list", { workspaceId: "nope" })).rejects.toMatchObject({
      code: RpcErrorCode.NotFound,
    });
  });

  test("puts a photo into a note as the type it says, and refuses bytes that are not that image", async () => {
    const { remote, attached } = notes();
    const photo = { workspaceId: "w1", noteId: "n1", mediaType: "image/jpeg", data: JPEG };
    expect(await ask(remote, "notes.attach", { ...photo, name: " IMG_0001 " })).toEqual({
      src: "screens/IMG_0001.jpg",
    });
    expect(attached).toEqual([{ workspaceId: "w1", noteId: "n1", ext: "jpg", name: "IMG_0001" }]);
    await expect(
      ask(remote, "notes.attach", { ...photo, mediaType: "image/png" }),
    ).rejects.toMatchObject({ code: RpcErrorCode.InvalidParams });
    await expect(ask(remote, "notes.attach", { ...photo, noteId: "gone" })).rejects.toMatchObject({
      code: RpcErrorCode.NotFound,
    });
    expect(attached).toHaveLength(1);
  });

  test("deletes a note another device asks for, and a note or workspace that is gone is not found", async () => {
    const removed: string[] = [];
    const { remote } = notes({
      remove: async (workspaceId, noteId) => {
        if (noteId === "gone")
          throw Object.assign(new Error("no note gone"), { code: "not-found" });
        removed.push(`${workspaceId}/${noteId}`);
      },
    });
    const del = (params: object) =>
      serveWith(() => services(), { notes: remote })({
        from: "phone",
        method: "notes.delete",
        params,
      });
    expect(await del({ workspaceId: "w1", noteId: "n1" })).toEqual({});
    await expect(del({ workspaceId: "w1", noteId: "gone" })).rejects.toMatchObject({
      code: RpcErrorCode.NotFound,
    });
    await expect(del({ workspaceId: "nope", noteId: "n1" })).rejects.toMatchObject({
      code: RpcErrorCode.NotFound,
    });
    expect(removed).toEqual(["w1/n1"]);
  });

  test("a note's transcript by its recording; a recording it has not, or several, is not found", async () => {
    const recording = (id: string) => ({
      id,
      startedAt: 1000,
      language: "en",
      takes: [],
      speakers: {},
      lines: [{ speaker: "s1", startMs: 0, endMs: 900, text: `in ${id}` }],
    });
    const note = { id: "n1", title: "Standup", updatedAt: 1000 };
    const s = {
      ...services(),
      notes: {
        list: async () => [note],
        read: async () => note,
        transcript: async () => ({
          version: 1,
          recordings: [recording("rec1aaaa"), recording("rec1bbbb")],
        }),
      },
    } as unknown as CliServices;
    const transcript = (recording: string) =>
      serveWith(() => s)({
        from: "phone",
        method: "notes.transcript",
        params: { workspaceId: "w1", note: "n1", recording },
      });
    expect(await transcript("rec1bbbb")).toMatchObject({
      id: "n1",
      recordings: [{ id: "rec1bbbb", lines: [{ text: "in rec1bbbb" }] }],
    });
    await expect(transcript("rec9")).rejects.toMatchObject({
      code: RpcErrorCode.NotFound,
      message: 'no recording "rec9"',
    });
    await expect(transcript("rec1")).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
  });

  test("thirty photos a minute from one device; more wait for the minute to pass", async () => {
    const { remote, attached } = notes();
    let now = 0;
    const serve = serveWith(() => services(), {
      notes: remote,
      photoQuota: new PhotoQuota(MAX_PHOTOS_PER_MINUTE, () => now),
    });
    const photo = { workspaceId: "w1", noteId: "n1", mediaType: "image/jpeg", data: JPEG };
    const attach = (from: string) => serve({ from, method: "notes.attach", params: photo });
    for (let i = 0; i < MAX_PHOTOS_PER_MINUTE; i++) await attach("phone");
    await expect(attach("phone")).rejects.toMatchObject({ code: RpcErrorCode.Unavailable });
    await attach("tablet");
    now += 60_000;
    await attach("phone");
    expect(attached).toHaveLength(MAX_PHOTOS_PER_MINUTE + 2);
  });

  test("the sessions' list tells the note being recorded into, while one is", async () => {
    const recording = {
      workspaceId: "w1",
      noteId: "n1",
      title: "주간 회의",
      recordedMs: 5000,
      at: 1000,
      paused: true,
    };
    const list = (rec?: typeof recording) =>
      serveWith(() => services(), { notes: notes({ recording: () => rec }).remote })({
        from: "phone",
        method: "sessions.list",
        params: {},
      }) as Promise<{ recording?: object }>;
    expect((await list(recording)).recording).toEqual(recording);
    expect(await list()).not.toHaveProperty("recording");
  });

  test("whatever the user lets other devices control", () => {
    expect(servesWith(false, false, false)).toContain("notes");
  });

  test("an image is known by its first bytes", () => {
    expect(looksLike(Buffer.from(JPEG, "base64"), "image/jpeg")).toBe(true);
    expect(looksLike(Buffer.from("\x89PNG\r\n", "latin1"), "image/png")).toBe(true);
    expect(looksLike(Buffer.from("GIF89a", "latin1"), "image/gif")).toBe(true);
    expect(looksLike(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"), "image/webp")).toBe(true);
    expect(looksLike(Buffer.from("<svg>", "latin1"), "image/png")).toBe(false);
  });
});

describe("serving a workspace's files found, and a commit", () => {
  const agentFs = {
    kind: "ssh",
    onAgentLifecycle: () => () => {},
    onAgentEvent: () => () => {},
    callAgentMethod: async (method: string) =>
      method === "search.files"
        ? { files: ["src/a.ts"], truncated: false }
        : { filesScanned: 0, matchesFound: 0, limitHit: false, elapsedMs: 0 },
  } as unknown as FsProvider;
  const serve = serveWith(services, {
    files: { fs: async () => agentFs, shrink: () => null },
    repositories: {
      repository: async () =>
        ({
          topLevel: "/src/app",
          commitDetail: async () => ({
            sha: "abcd1234",
            parents: [],
            subject: "First",
            author: "Me",
            authorEmail: "me@example.com",
            committerTs: "2026-01-01T00:00:00Z",
            message: "First",
            body: "",
            files: [],
          }),
          log: async function* () {
            yield { entries: [] };
            return { count: 0 };
          },
        }) as unknown as RemoteRepository,
      readUntracked: async () => ({ text: "", truncated: false }),
    },
  });

  test("by name, for text, and a commit, each in its workspace", async () => {
    expect(
      await serve({ from: "d", method: "files.find", params: { workspaceId: "w1", query: "a" } }),
    ).toEqual({ files: ["src/a.ts"] });
    expect(
      await serve({ from: "d", method: "files.search", params: { workspaceId: "w1", query: "a" } }),
    ).toEqual({ files: [] });
    expect(
      await serve({ from: "d", method: "git.show", params: { workspaceId: "w1", hash: "abcd" } }),
    ).toMatchObject({ hash: "abcd1234", at: Date.parse("2026-01-01T00:00:00Z"), files: [] });
    await expect(
      serve({ from: "d", method: "files.find", params: { workspaceId: "nope", query: "a" } }),
    ).rejects.toMatchObject({ code: 1001 });
  });

  test("two searches of one device's at once; another waits for one to end", async () => {
    const pending: Array<() => void> = [];
    const slowFs = {
      ...agentFs,
      callAgentMethod: (method: string) =>
        new Promise((resolve) =>
          pending.push(() =>
            resolve(
              method === "search.files"
                ? { files: [], truncated: false }
                : { filesScanned: 0, matchesFound: 0, limitHit: false, elapsedMs: 0 },
            ),
          ),
        ),
    } as unknown as FsProvider;
    const slow = serveWith(services, { files: { fs: async () => slowFs, shrink: () => null } });
    const find = (from: string) =>
      slow({ from, method: "files.find", params: { workspaceId: "w1", query: "a" } });
    const first = [find("d"), find("d")];
    await Bun.sleep(0);
    await expect(find("d")).rejects.toMatchObject({
      code: 1003,
      message: expect.stringContaining("2 searches running"),
    });
    const other = find("e");
    await Bun.sleep(0);
    for (const done of pending.splice(0)) done();
    await Promise.all([...first, other]);
    const again = find("d");
    await Bun.sleep(0);
    for (const done of pending.splice(0)) done();
    expect(await again).toEqual({ files: [] });
  });

  test("not served without the files", async () => {
    await expect(
      serveWith(services)({
        from: "d",
        method: "files.search",
        params: { workspaceId: "w1", query: "a" },
      }),
    ).rejects.toMatchObject({ code: -32601 });
  });
});

describe("serving a chat's settings", () => {
  const choices = {
    agent: "claude",
    model: "sonnet",
    effort: "high",
    mode: "default",
    models: [{ value: "sonnet", name: "Sonnet" }],
    efforts: ["low", "high"],
  };
  function settingsServices(now: Record<string, unknown> = choices) {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        return now;
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }
  const tab = { workspaceId: "w1", tabId: "t1" };

  test("tells what the chat runs with and every mode it may take, the dangerous one marked", async () => {
    const { serve } = settingsServices();
    const got = (await serve({ from: "d", method: "chat.settings", params: tab })) as {
      model: string;
      options: { models: unknown[]; modes: { id: string; dangerous?: boolean }[] };
    };
    expect(got).toMatchObject({ agent: "claude", model: "sonnet", permissionMode: "default" });
    expect(got.options.models).toEqual([{ id: "sonnet", label: "Sonnet" }]);
    expect(got.options.modes.map((m) => m.id)).toContain("acceptEdits");
    expect(got.options.modes.find((m) => m.dangerous)?.id).toBe("bypassPermissions");
  });

  test("sets them as the user, and refuses the dangerous mode a policy turned off", async () => {
    const { serve, asked } = settingsServices();
    await serve({
      from: "d",
      method: "chat.configure",
      params: { ...tab, model: "sonnet", permissionMode: "acceptEdits" },
    });
    expect(asked).toEqual([
      ["chat.settings", { ...tab, settings: { model: "sonnet", mode: "acceptEdits" }, user: true }],
    ]);
    const blocked = settingsServices({ ...choices, dangerousBlocked: "disabled by policy" });
    await expect(
      blocked.serve({
        from: "d",
        method: "chat.configure",
        params: { ...tab, permissionMode: "bypassPermissions" },
      }),
    ).rejects.toMatchObject({ code: 1002, message: expect.stringContaining("disabled by policy") });
  });
});

describe("renaming a chat", () => {
  test("as its tab's rename does; refused when only spaces", async () => {
    const asked: unknown[] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string; title?: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        return { title: args.title };
      },
    } as unknown as CliServices;
    const serve = serveWith(() => s);
    const params = { workspaceId: "w1", tabId: "t1", title: "Build fix" };
    expect(await serve({ from: "d", method: "chat.rename", params })).toEqual({
      title: "Build fix",
    });
    expect(asked).toEqual([["chat.rename", params]]);
    await expect(
      serve({ from: "d", method: "chat.rename", params: { ...params, title: "   " } }),
    ).rejects.toMatchObject({ code: -32602 });
  });
});

describe("moving a chat to another profile", () => {
  function profileServices(fail?: string) {
    const asked: unknown[] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string; tabId?: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        if (fail) throw new Error(fail);
        return { from: "Personal", to: "Work" };
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }

  test("as its profile chip does, going on with the conversation unless asked for a new one", async () => {
    const { serve, asked } = profileServices();
    const tab = { workspaceId: "w1", tabId: "t1" };
    expect(
      await serve({ from: "d", method: "chat.profile", params: { ...tab, profile: "Work" } }),
    ).toEqual({ from: "Personal", to: "Work" });
    await serve({
      from: "d",
      method: "chat.profile",
      params: { workspaceId: "w2", tabId: "t4", profile: "Work", fresh: true },
    });
    expect(asked).toEqual([
      ["chat.profile", { ...tab, profile: "Work", fresh: false }],
      ["chat.profile", { workspaceId: "w2", tabId: "t4", profile: "Work", fresh: true }],
    ]);
  });

  test("one that may stop the turn says so to the app (0.13.0)", async () => {
    const { serve, asked } = profileServices();
    const tab = { workspaceId: "w1", tabId: "t1" };
    await serve({
      from: "d",
      method: "chat.profile",
      params: { ...tab, profile: "Work", stop: true },
    });
    expect(asked).toEqual([
      ["chat.profile", { ...tab, profile: "Work", fresh: false, stop: true }],
    ]);
  });

  test("a profile its agent lacks is a wrong param; a chat busy or asking cannot now", async () => {
    const params = { workspaceId: "w1", tabId: "t1", profile: "Nope" };
    await expect(
      profileServices('claude has no profile "Nope"; it has Personal, Work').serve({
        from: "d",
        method: "chat.profile",
        params,
      }),
    ).rejects.toMatchObject({ code: RpcErrorCode.InvalidParams });
    await expect(
      profileServices("it is working; its turn would stop (wait for it: chat wait)").serve({
        from: "d",
        method: "chat.profile",
        params,
      }),
    ).rejects.toMatchObject({
      code: RpcErrorCode.Unavailable,
      message: expect.stringContaining("working"),
    });
  });

  test("only a chat's", async () => {
    const { serve, asked } = profileServices();
    await expect(
      serve({
        from: "d",
        method: "chat.profile",
        params: { workspaceId: "w1", tabId: "t2", profile: "Work" },
      }),
    ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
    expect(asked).toEqual([]);
  });
});

describe("serving one tool call", () => {
  const tab = { workspaceId: "w1", tabId: "t1" };
  function toolServices() {
    const asked: number[] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (
        op: string,
        args: { workspaceId: string; toolUseId?: string; maxText?: number },
      ) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        if (args.toolUseId === "nope") throw new Error("no tool call nope in that tab");
        asked.push(args.maxText ?? 0);
        const text = '"'.repeat(Math.min(args.maxText ?? 0, 600_000));
        return {
          id: "tu1",
          name: "Bash",
          input: {},
          status: "done",
          parentToolUseId: null,
          result: { text, isError: false, images: [] },
        };
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }

  test("with as much of its result as a frame takes, and NotFound for none", async () => {
    const { serve, asked } = toolServices();
    const tool = (await serve({
      from: "d",
      method: "chat.tool",
      params: { ...tab, toolUseId: "tu1" },
    })) as {
      result: { text: string };
    };
    expect(asked.length).toBeGreaterThan(1);
    expect(tool.result.text.length).toBeGreaterThan(100_000);
    await expect(
      serve({ from: "d", method: "chat.tool", params: { ...tab, toolUseId: "nope" } }),
    ).rejects.toMatchObject({ code: 1001 });
  });
});

describe("serving a chat's side panel", () => {
  const tab = { workspaceId: "w1", tabId: "t1" };
  function panelServices(files: number) {
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        if (op === "chat.stopTask") throw new Error("no task b9 in that tab");
        return {
          todos: [],
          tasks: [],
          agents: [],
          changedFiles: Array.from({ length: files }, (_, i) => ({
            path: `/src/app/${"d/".repeat(200)}${i}.ts`,
          })),
          context: null,
          goal: null,
        };
      },
    } as unknown as CliServices;
    return serveWith(() => s);
  }

  test("its changed files cut to what goes in a frame", async () => {
    const few = (await panelServices(3)({ from: "d", method: "chat.panel", params: tab })) as {
      changedFiles: unknown[];
    };
    expect(few.changedFiles).toHaveLength(3);
    const many = (await panelServices(5000)({ from: "d", method: "chat.panel", params: tab })) as {
      changedFiles: unknown[];
    };
    expect(many.changedFiles.length).toBeLessThan(5000);
    expect(many.changedFiles.length).toBeGreaterThan(0);
  });

  test("NotFound for a task the chat does not have", async () => {
    await expect(
      panelServices(0)({ from: "d", method: "chat.stopTask", params: { ...tab, taskId: "b9" } }),
    ).rejects.toMatchObject({ code: 1001 });
  });
});

describe("serving the conversations of the past", () => {
  function historyServices(fail?: string) {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: unknown) => {
        asked.push([op, args]);
        if (fail) throw new Error(fail);
        return op === "chat.history"
          ? { sessions: [{ sessionId: "s1", title: "t", at: 1, cwd: "/src/app", profile: "p" }] }
          : { tabId: "t7" };
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }

  test("lists them for a workspace, and opens one in a new chat", async () => {
    const { serve, asked } = historyServices();
    const listed = (await serve({
      from: "d",
      method: "history.list",
      params: { workspaceId: "w1", agent: "claude", query: "build" },
    })) as { sessions: unknown[] };
    expect(listed.sessions).toHaveLength(1);
    expect(
      await serve({
        from: "d",
        method: "chat.resume",
        params: { workspaceId: "w1", agent: "codex", sessionId: "th1" },
      }),
    ).toEqual({ tabId: "t7" });
    expect(asked).toEqual([
      [
        "chat.history",
        { workspaceId: "w1", agent: "claude", hideAgentOpened: true, query: "build" },
      ],
      ["chat.resume", { workspaceId: "w1", agent: "codex", sessionId: "th1" }],
    ]);
  });

  test("marks only peer Codex picker requests for scoped catalog reuse", async () => {
    const { serve, asked } = historyServices();
    await serve({
      from: "d",
      method: "history.list",
      params: { workspaceId: "w1", agent: "codex", query: "build", limit: 100 },
    });
    expect(asked).toEqual([
      [
        "chat.history",
        {
          workspaceId: "w1",
          agent: "codex",
          query: "build",
          limit: 100,
          peer: true,
          hideAgentOpened: true,
        },
      ],
    ]);
  });

  test("NotFound for no such workspace or conversation", async () => {
    const params = { workspaceId: "nope", agent: "claude", sessionId: "s9" };
    await expect(
      historyServices().serve({ from: "d", method: "chat.resume", params }),
    ).rejects.toMatchObject({ code: 1001 });
    await expect(
      historyServices("no conversation s9 in that workspace's folder").serve({
        from: "d",
        method: "chat.resume",
        params: { ...params, workspaceId: "w1" },
      }),
    ).rejects.toMatchObject({ code: 1001 });
  });
});

describe("rewinding, forking and more of a Claude chat", () => {
  const tab = { workspaceId: "w1", tabId: "t1" };
  function actionServices(answer: (op: string) => unknown = () => ({})) {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        const a = answer(op);
        if (a instanceof Error) throw a;
        return a;
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }

  test("each goes to the app's chat as asked", async () => {
    const { serve, asked } = actionServices((op) =>
      op === "chat.fork"
        ? { tabId: "t9", draft: "again" }
        : op === "chat.rewindPreview"
          ? { canRewind: true, filesChanged: ["/src/app/a.ts"], insertions: 2, deletions: 1 }
          : {},
    );
    expect(
      await serve({ from: "d", method: "chat.rewindPreview", params: { ...tab, itemKey: "u1" } }),
    ).toEqual({ canRewind: true, filesChanged: ["/src/app/a.ts"], insertions: 2, deletions: 1 });
    expect(
      await serve({
        from: "d",
        method: "chat.rewind",
        params: { ...tab, itemKey: "u1", files: true },
      }),
    ).toEqual({});
    expect(
      await serve({ from: "d", method: "chat.fork", params: { ...tab, itemKey: "u1" } }),
    ).toEqual({ tabId: "t9", draft: "again" });
    await serve({ from: "d", method: "chat.fork", params: tab });
    await serve({ from: "d", method: "chat.background", params: { ...tab, toolUseId: "c1" } });
    await serve({ from: "d", method: "chat.remoteControl", params: { ...tab, enabled: true } });
    expect(asked).toEqual([
      ["chat.rewindPreview", { ...tab, itemKey: "u1" }],
      ["chat.rewind", { ...tab, itemKey: "u1", files: true }],
      ["chat.fork", { ...tab, itemKey: "u1" }],
      ["chat.fork", tab],
      ["chat.background", { ...tab, toolUseId: "c1" }],
      ["chat.remoteControl", { ...tab, enabled: true }],
    ]);
  });

  test("its MCP servers are worked as its panel does, a sign-in's page coming back (0.13.0)", async () => {
    const { serve, asked } = actionServices((op) =>
      op === "chat.mcp" ? { authUrl: "https://example.com/auth", back: true } : {},
    );
    const signIn = {
      ...tab,
      server: "notes",
      action: "signIn" as const,
      redirectUri: "http://localhost:4567/callback",
    };
    expect(await serve({ from: "d", method: "chat.mcp", params: signIn })).toEqual({
      authUrl: "https://example.com/auth",
      back: true,
    });
    await expect(
      serve({
        from: "d",
        method: "chat.mcp",
        params: { workspaceId: "w2", tabId: "t4", server: "notes", action: "reconnect" },
      }),
    ).rejects.toMatchObject({ code: 1001 });
    expect(asked).toEqual([["chat.mcp", signIn]]);
  });

  test("its program is started again as its banner does, a Claude or Codex chat's (0.13.0)", async () => {
    const { serve, asked } = actionServices(() => ({}));
    await serve({ from: "d", method: "chat.restart", params: tab });
    expect(asked).toEqual([["chat.restart", tab]]);
  });

  test("a Codex chat's program is asked again whether it is signed in, as its banner does (0.13.0)", async () => {
    const codex = { workspaceId: "w2", tabId: "t4" };
    const { serve, asked } = actionServices(() => ({ signedOut: false }));
    expect(await serve({ from: "d", method: "chat.checkSignIn", params: codex })).toEqual({
      signedOut: false,
    });
    expect(asked).toEqual([["chat.checkSignIn", codex]]);
    await expect(serve({ from: "d", method: "chat.checkSignIn", params: tab })).rejects.toThrow();
  });

  test("a file the chat changed is told as it was before, where it is kept and fits (0.13.0)", async () => {
    const path = "/src/app/a.ts";
    let kept: { found: boolean; before: string | null } = { found: true, before: "was\n" };
    const { serve, asked } = actionServices(() => kept);
    expect(await serve({ from: "d", method: "chat.original", params: { ...tab, path } })).toEqual({
      before: "was\n",
    });
    expect(asked).toEqual([["chat.original", { ...tab, path }]]);
    kept = { found: true, before: null };
    expect(await serve({ from: "d", method: "chat.original", params: { ...tab, path } })).toEqual({
      before: null,
    });
    kept = { found: false, before: null };
    await expect(
      serve({ from: "d", method: "chat.original", params: { ...tab, path } }),
    ).rejects.toMatchObject({ code: 1001 });
    kept = { found: true, before: "x".repeat(2 * 1024 * 1024) };
    await expect(
      serve({ from: "d", method: "chat.original", params: { ...tab, path } }),
    ).rejects.toMatchObject({ code: 1003 });
  });

  test("its Claude Code settings are read and saved as its dialog does them (0.13.0)", async () => {
    const config = {
      keys: [{ key: "verbose", group: "other" as const, kind: "boolean" as const, value: false }],
      models: [],
    };
    const { serve, asked } = actionServices((op) => (op === "chat.config" ? { config } : {}));
    expect(await serve({ from: "d", method: "chat.config", params: tab })).toEqual({ config });
    const set = { ...tab, set: { changes: { verbose: true } } };
    await serve({ from: "d", method: "chat.config", params: set });
    const codex = { workspaceId: "w2", tabId: "t4" };
    await serve({ from: "d", method: "chat.config", params: codex });
    await expect(
      serve({ from: "d", method: "chat.config", params: { workspaceId: "w1", tabId: "t2" } }),
    ).rejects.toMatchObject({ code: 1001 });
    expect(asked).toEqual([
      ["chat.config", tab],
      ["chat.config", set],
      ["chat.config", codex],
    ]);
  });

  test("Codex fork reaches the same busy guard; a missing rewind item returns NotFound", async () => {
    const { serve } = actionServices((op) =>
      op === "chat.rewind" ? new Error("no item u9 in that tab") : new Error("a turn is running"),
    );
    await expect(
      serve({
        from: "d",
        method: "chat.fork",
        params: { workspaceId: "w2", tabId: "t4" },
      }),
    ).rejects.toMatchObject({ code: 1003 });
    await expect(
      serve({ from: "d", method: "chat.rewind", params: { ...tab, itemKey: "u9", files: false } }),
    ).rejects.toMatchObject({ code: 1001 });
    await expect(
      serve({ from: "d", method: "chat.background", params: { ...tab, toolUseId: "c1" } }),
    ).rejects.toMatchObject({ code: 1003 });
  });

  test("a past conversation goes on in the chat named, of its agent", async () => {
    const { serve, asked } = actionServices(() => ({ tabId: "t1" }));
    expect(
      await serve({
        from: "d",
        method: "chat.resume",
        params: { workspaceId: "w1", agent: "claude", sessionId: "s1", tabId: "t1" },
      }),
    ).toEqual({ tabId: "t1" });
    expect(asked).toEqual([
      ["chat.resume", { workspaceId: "w1", agent: "claude", sessionId: "s1", tabId: "t1" }],
    ]);
    await expect(
      serve({
        from: "d",
        method: "chat.resume",
        params: { workspaceId: "w1", agent: "codex", sessionId: "s1", tabId: "t1" },
      }),
    ).rejects.toMatchObject({ code: 1001 });
  });
});

describe("when a message goes, and the ones held for after the turn", () => {
  const tab = { workspaceId: "w1", tabId: "t1" };
  function sendServices(answer: (op: string) => unknown = () => ({})) {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        const a = answer(op);
        if (a instanceof Error) throw a;
        return a;
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }

  test("a message goes when asked, and one held tells its id", async () => {
    const { serve, asked } = sendServices((op) => (op === "chat.send" ? { heldId: "q1" } : {}));
    expect(
      await serve({
        from: "d",
        method: "chat.send",
        params: { ...tab, text: "hi", when: "after" },
      }),
    ).toEqual({ at: 1000, heldId: "q1" });
    await serve({ from: "d", method: "chat.send", params: { ...tab, text: "now", when: "now" } });
    await serve({ from: "d", method: "chat.send", params: { ...tab, text: "next" } });
    expect(asked).toEqual([
      ["chat.send", { ...tab, text: "hi", user: true, when: "after", device: "d" }],
      ["chat.send", { ...tab, text: "now", user: true, when: "now" }],
      ["chat.send", { ...tab, text: "next", user: true }],
    ]);
  });

  test("a user nonce is scoped to the authenticated sender and echoed only on acceptance", async () => {
    const clientNonce = "4df598dc-f794-42a4-b204-d43a3a137be3";
    const { serve, asked } = sendServices(() => ({ itemKey: "u-57" }));
    const params = { ...tab, text: "repeat", clientNonce, clientDeviceId: "spoofed" };
    expect(await serve({ from: "actual", method: "chat.send", params })).toEqual({
      at: 1000,
      itemKey: "u-57",
      clientNonce,
    });
    expect(asked).toEqual([
      [
        "chat.send",
        {
          ...tab,
          text: "repeat",
          user: true,
          submission: { clientNonce, clientDeviceId: "actual" },
        },
      ],
    ]);
    const timedOut = sendServices(() => new Error("NexusCode's window did not answer"));
    await expect(
      timedOut.serve({ from: "actual", method: "chat.send", params }),
    ).rejects.toMatchObject({
      data: { outcome: "unknown" },
    });
    const rejected = sendServices(() => ({ rejected: "input refused" }));
    await expect(
      rejected.serve({ from: "actual", method: "chat.send", params }),
    ).rejects.toMatchObject({
      data: { outcome: "rejected" },
    });
  });

  test("a default Codex send can be held and keeps its authenticated device and nonce", async () => {
    const clientNonce = "4df598dc-f794-42a4-b204-d43a3a137be3";
    const codex = { workspaceId: "w2", tabId: "t4" };
    const { serve, asked } = sendServices(() => ({ heldId: "held" }));
    expect(
      await serve({
        from: "phone",
        method: "chat.send",
        params: { ...codex, text: "next", clientNonce },
      }),
    ).toEqual({ at: 1000, heldId: "held", clientNonce });
    expect(asked).toEqual([
      [
        "chat.send",
        {
          ...codex,
          text: "next",
          user: true,
          device: "phone",
          submission: { clientNonce, clientDeviceId: "phone" },
        },
      ],
    ]);
  });

  test("a held message is taken back whole, or changed; an unread one withdrawn; the unread hurried", async () => {
    const { serve, asked } = sendServices((op) =>
      op === "chat.unqueue"
        ? { text: "the whole text" }
        : op === "chat.withdraw"
          ? { withdrawn: true }
          : {},
    );
    expect(
      await serve({ from: "d", method: "chat.unqueue", params: { ...tab, id: "q1" } }),
    ).toEqual({ text: "the whole text" });
    expect(
      await serve({ from: "d", method: "chat.editHeld", params: { ...tab, id: "q2", text: "b" } }),
    ).toEqual({});
    expect(
      await serve({ from: "d", method: "chat.withdraw", params: { ...tab, itemKey: "u3" } }),
    ).toEqual({ withdrawn: true });
    expect(await serve({ from: "d", method: "chat.hurry", params: tab })).toEqual({});
    expect(asked).toEqual([
      ["chat.unqueue", { ...tab, id: "q1" }],
      ["chat.editHeld", { ...tab, id: "q2", text: "b", device: "d" }],
      ["chat.withdraw", { ...tab, itemKey: "u3" }],
      ["chat.hurry", tab],
    ]);
  });

  test("NotFound once a held message went; InvalidParams for an empty one; withdraw and hurry a Claude chat's", async () => {
    const { serve } = sendServices((op) =>
      op === "chat.editHeld"
        ? new Error("a message needs text or an image")
        : new Error("no held message q1: it went"),
    );
    await expect(
      serve({ from: "d", method: "chat.unqueue", params: { ...tab, id: "q1" } }),
    ).rejects.toMatchObject({ code: 1001 });
    await expect(
      serve({ from: "d", method: "chat.editHeld", params: { ...tab, id: "q1", text: " " } }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      serve({ from: "d", method: "chat.hurry", params: { workspaceId: "w2", tabId: "t4" } }),
    ).rejects.toMatchObject({ code: 1001 });
  });
});

describe("editing a workspace from another device", () => {
  function editable() {
    const edits: unknown[] = [];
    const base = services();
    const root = {
      id: "w1",
      name: "app",
      rootPath: "/src/app",
      pinned: false,
      color: "auto" as const,
    };
    const s = {
      ...base,
      listWorkspaces: () => [root, { ...root, id: "w2", task: { parentId: "w1" } }],
      editWorkspace: (id: string, edit: object) => {
        edits.push([id, edit]);
        return { ...root, ...edit };
      },
    } as unknown as CliServices;
    const serve = serveWith(() => s);
    return {
      edits,
      edit: (params: Record<string, unknown>) =>
        serve({ from: "p", method: "workspace.edit", params }),
    };
  }

  test("changes only what differs and answers with the workspace as it is now", async () => {
    const { edits, edit } = editable();
    expect(await edit({ workspaceId: "w1", name: "site", color: "blue", pinned: false })).toEqual({
      workspace: { id: "w1", name: "site", path: "/src/app", color: "blue" },
    });
    expect(await edit({ workspaceId: "w1", pinned: true })).toMatchObject({
      workspace: { pinned: true },
    });
    await edit({ workspaceId: "w1", name: "app" });
    expect(edits).toEqual([
      ["w1", { name: "site", color: "blue" }],
      ["w1", { pinned: true }],
    ]);
  });

  test("not a worktree, an unknown color or workspace, nor for an agent", async () => {
    const { edits, edit } = editable();
    await expect(edit({ workspaceId: "w2", name: "x" })).rejects.toMatchObject({ code: -32602 });
    await expect(edit({ workspaceId: "w1", color: "mauve" })).rejects.toMatchObject({
      code: -32602,
    });
    await expect(edit({ workspaceId: "gone", name: "x" })).rejects.toMatchObject({ code: 1001 });
    await expect(
      edit({ workspaceId: "w1", name: "x", from: { kind: "tab", workspaceId: "w1", tabId: "t" } }),
    ).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
    expect(edits).toEqual([]);
  });

  test("served only while chat control is allowed", () => {
    expect(servesWith(true)).toContain("workspace.edit");
    expect(servesWith(false, true, true)).not.toContain("workspace.edit");
  });
});

describe("terminals not started yet", () => {
  test("are told only to a device that knows them and may start them", async () => {
    const base = services();
    const ui = withSessionsSnapshot((async (op, args) => {
      if (op !== "tabs.list") return base.ui(op, args);
      return {
        tabs:
          args.workspaceId === "w1"
            ? [{ id: "cold", type: "terminal", title: "zsh", unstarted: true }]
            : [],
      };
    }) as CliServices["ui"]);
    const snapshot = await snapshotSessions({ ...base, ui }, undefined);
    const told = async (terminal: boolean, schema?: string) =>
      (await snapshot.forDevice({ chat: true, terminal }, schema)).sessions;
    expect(await told(true, "0.53.0")).toMatchObject([
      { tabId: "cold", state: "idle", unstarted: true },
    ]);
    expect(await told(true, "0.52.0")).toEqual([]);
    expect(await told(true)).toEqual([]);
    expect(await told(false, "0.53.0")).toEqual([]);
  });
});

describe("adding a workspace from another device", () => {
  test("a folder is added and the user told which device added it; one listed is given back", async () => {
    const folder = await realpath(await mkdtemp(join(tmpdir(), "ws-create-")));
    const added: unknown[] = [];
    const told: unknown[] = [];
    const base = services();
    const listed = { id: "w9", name: "site", rootPath: folder };
    const s = {
      ...base,
      addWorkspace: async (location: unknown, name: string | undefined) => {
        added.push([location, name]);
        return { workspace: { ...listed, ...(name ? { name } : {}) }, added: added.length === 1 };
      },
      notify: (...args: unknown[]) => {
        told.push(args);
        return true;
      },
    } as unknown as CliServices;
    const serve = serveWith(() => s, { deviceName: (id) => (id === "p" ? "iPhone" : undefined) });
    expect(
      await serve({
        from: "p",
        method: "workspace.create",
        params: { path: folder, name: "Site" },
      }),
    ).toEqual({ workspace: { id: "w9", name: "Site", path: folder }, created: true });
    expect(
      await serve({ from: "p", method: "workspace.create", params: { path: folder } }),
    ).toMatchObject({ created: false });
    expect(added[0]).toEqual([{ kind: "local", rootPath: folder }, "Site"]);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject(["w9", "", expect.stringContaining("iPhone"), folder]);
    await rm(folder, { recursive: true, force: true });
  });

  test("not a drive's root, the home folder or one above it, nor the system's", async () => {
    const serve = serveWith(() => services());
    const create = (path: string) =>
      serve({ from: "p", method: "workspace.create", params: { path } });
    await expect(create(homedir())).rejects.toMatchObject({ code: 1002 });
    await expect(create(dirname(homedir()))).rejects.toMatchObject({ code: 1002 });
    if (process.platform !== "win32") {
      await expect(create("/")).rejects.toMatchObject({ code: 1002 });
      await expect(create("/usr")).rejects.toMatchObject({ code: 1002 });
    }
  });

  test("a network or device path on Windows is turned down before it is read", async () => {
    const windows = { platform: "win32" as const, home: () => "C:\\Users\\me" };
    const serve = serveWith(() => services(), { folders: windows });
    for (const path of ["\\\\host\\share\\x", "//host/share", "\\\\?\\C:\\work"]) {
      await expect(
        serve({ from: "p", method: "workspace.create", params: { path } }),
      ).rejects.toMatchObject({ code: -32602 });
      await expect(
        serve({ from: "p", method: "folders.list", params: { path } }),
      ).rejects.toMatchObject({ code: -32602 });
    }
  });

  test("a path that is no folder is NotFound, a relative one InvalidParams", async () => {
    const serve = serveWith(() => services());
    await expect(
      serve({ from: "p", method: "workspace.create", params: { path: "/no/such/folder/here" } }),
    ).rejects.toMatchObject({ code: 1001 });
    await expect(
      serve({ from: "p", method: "workspace.create", params: { path: "relative/dir" } }),
    ).rejects.toMatchObject({ code: -32602 });
  });
});

describe("serving a chat's slash commands", () => {
  const commands = [
    { name: "review", description: "Review", runs: "send" },
    { name: "model", description: "Model", runs: "settings", sets: "model" },
    { name: "btw", description: "Aside", runs: "command", args: "<question>" },
  ];
  const listedCommands = [...commands, { name: "add-dir", description: "Add", runs: "command" }];
  function commandServicesWith(base: CliServices) {
    const asked: [string, unknown][] = [];
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        if (op === "chat.state") return { agent: "claude", state: "idle" };
        asked.push([op, args]);
        return op === "chat.commands" ? { commands: listedCommands } : { message: "an answer" };
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }
  function commandServices() {
    return commandServicesWith(services());
  }
  const tab = { workspaceId: "w1", tabId: "t1" };

  test("lists them, and runs one of the app's with what follows it", async () => {
    const { serve, asked } = commandServices();
    expect(await serve({ from: "d", method: "chat.commands", params: tab })).toEqual({
      commands: listedCommands,
    });
    const ran = await serve({
      from: "d",
      method: "chat.command",
      params: { ...tab, name: "/btw", args: "why?" },
    });
    expect(ran).toEqual({ message: "an answer" });
    expect(asked.at(-1)).toEqual(["chat.command", { ...tab, name: "btw", args: "why?" }]);
  });

  test("an @'s suggestions come from the tab's agent, as many as a frame takes", async () => {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        return { paths: Array.from({ length: 150 }, (_, i) => `f${i}.ts`) };
      },
    } as unknown as CliServices;
    const result = (await serveWith(() => s)({
      from: "d",
      method: "chat.fileSuggestions",
      params: { ...tab, query: "f" },
    })) as { paths: string[] };
    expect(result.paths).toHaveLength(100);
    expect(result.paths[0]).toBe("f0.ts");
    expect(asked).toEqual([["chat.fileSuggestions", { ...tab, query: "f" }]]);
  });

  test("an @ on a network, device or automount path is not passed to the tab's agent", async () => {
    const asked: string[] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string; query?: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push(args.query ?? "");
        return { paths: ["a.ts"] };
      },
    } as unknown as CliServices;
    const serve = serveWith(() => s);
    const suggest = (query: string) =>
      serve({ from: "d", method: "chat.fileSuggestions", params: { ...tab, query } }) as Promise<{
        paths: string[];
      }>;
    for (const query of [
      String.raw`\\attacker\s\ `.trim(),
      String.raw`@\\attacker\s`,
      "@//attacker/s/",
      String.raw`"@\\127.0.0.1\qa-none-462"`,
      String.raw`@\\?\UNC\h\s`,
      String.raw`@\??\UNC\h\s`,
      "@/??/UNC/h/s",
      String.raw`@\\.\C:\a`,
      String.raw`@/x/../\h\s`,
      "@/net/attacker/",
      "/Network/Servers/h",
      "@/x/../net/h",
    ]) {
      expect(await suggest(query)).toEqual({ paths: [] });
    }
    expect(asked).toEqual([]);
    for (const query of ["@src/a", "@/Users/me/net", String.raw`@C:\Users\me`, ""]) {
      expect(await suggest(query)).toEqual({ paths: ["a.ts"] });
    }
    expect(asked).toEqual(["@src/a", "@/Users/me/net", String.raw`@C:\Users\me`, ""]);
  });

  test("an @ that reaches a network or automount path from home or the workspace is not passed on", async () => {
    const asked: string[] = [];
    const base = services();
    const listed = base.listWorkspaces();
    const suggestUnder = (rootPath: string) => {
      const s = {
        ...base,
        listWorkspaces: () => listed.map((w) => (w.id === "w1" ? { ...w, rootPath } : w)),
        ui: async (op: string, args: { workspaceId: string; query?: string }) => {
          if (op === "tabs.list") return base.ui("tabs.list", args);
          asked.push(args.query ?? "");
          return { paths: ["a.ts"] };
        },
      } as unknown as CliServices;
      return (query: string) =>
        chatFileSuggestions(s, { ...tab, query }, { home: () => "/home/me" });
    };
    const refused: [string, string[]][] = [
      [
        "/qa/w",
        [
          "@~/../../net/h/",
          "~/../../Network/s",
          '"@~/../../net/h"',
          "@../../../net/h/",
          "../../net/h",
          "@../../../../net/h/",
          "@./../../net/h",
          "@sub/../../../net/h",
          "@../../System/Volumes/Data/net/h",
        ],
      ],
      ["/net/h/w", ["@../w2/a", "@../../h2/a"]],
      [String.raw`\\nas\share\w`, [String.raw`@..\other\a`]],
    ];
    for (const [rootPath, queries] of refused) {
      const suggest = suggestUnder(rootPath);
      for (const query of queries) {
        expect([query, await suggest(query)]).toEqual([query, { paths: [] }]);
      }
    }
    expect(asked).toEqual([]);
    const passed: [string, string[]][] = [
      ["/qa/w", ["@~/src", "@~", "@../sibling/a", "@sub/../a", "@~/net/h"]],
      ["/net/h/w", ["@sub/a", "@./a"]],
      [String.raw`C:\qa\w`, [String.raw`@..\..\x`, "@../../net/h"]],
      [String.raw`\\nas\share\w`, [String.raw`@sub\a`, "@sub/a"]],
    ];
    for (const [rootPath, queries] of passed) {
      const suggest = suggestUnder(rootPath);
      for (const query of queries) {
        expect([query, await suggest(query)]).toEqual([query, { paths: ["a.ts"] }]);
      }
    }
    expect(asked).toEqual(passed.flatMap(([, queries]) => queries));
  });

  test("/add-dir adds a folder by its real path, from the workspace's, and not one that opens the disk", async () => {
    const { serve, asked } = commandServices();
    const root = await realpath(await mkdtemp(join(tmpdir(), "add-dir-")));
    await mkdir(join(root, "sub"));
    const s = services();
    const listed = s.listWorkspaces();
    const withRoot = {
      ...s,
      listWorkspaces: () => listed.map((w) => (w.id === "w1" ? { ...w, rootPath: root } : w)),
    } as unknown as CliServices;
    const add = (args: string, through = serve) =>
      through({ from: "d", method: "chat.command", params: { ...tab, name: "add-dir", args } });
    await add(join(root, "sub"));
    expect(asked.at(-1)).toEqual([
      "chat.command",
      { ...tab, name: "add-dir", args: join(root, "sub") },
    ]);
    await expect(add("/")).rejects.toMatchObject({ code: 1002 });
    await expect(add("~")).rejects.toMatchObject({ code: 1002 });
    const relative = commandServicesWith(withRoot);
    await add("sub", relative.serve);
    expect(relative.asked.at(-1)).toEqual([
      "chat.command",
      { ...tab, name: "add-dir", args: join(root, "sub") },
    ]);
    await rm(root, { recursive: true, force: true });
  });

  test("sends the agent's own and the settings elsewhere, and refuses one it does not list", async () => {
    const { serve, asked } = commandServices();
    const run = (name: string) =>
      serve({ from: "d", method: "chat.command", params: { ...tab, name } });
    await expect(run("review")).rejects.toMatchObject({
      code: -32602,
      message: expect.stringContaining("chat.send"),
    });
    await expect(run("model")).rejects.toMatchObject({
      message: expect.stringContaining("chat.configure"),
    });
    await expect(run("logout")).rejects.toMatchObject({ code: -32602 });
    expect(asked.some(([op]) => op === "chat.command")).toBe(false);
  });
});

describe("serving a chat's controls", () => {
  function recording(fail?: string, responses: Record<string, unknown> = {}) {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        if (fail) throw new Error(fail);
        return responses[op] ?? (op === "chat.open" ? { tabId: "t9" } : {});
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }
  const tab = { workspaceId: "w1", tabId: "t1" };

  test("sends as the user, who may write while the chat asks", async () => {
    const { serve, asked } = recording();
    expect(
      await serve({ from: "d", method: "chat.send", params: { ...tab, text: "go on" } }),
    ).toEqual({ at: 1000 });
    expect(asked).toEqual([["chat.send", { ...tab, text: "go on", user: true }]]);
  });

  test("an agent's message, as the user lets agents act here, shows as that agent's", async () => {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        return op === "chat.settings" ? { agent: "claude", models: [], efforts: [] } : {};
      },
    } as unknown as CliServices;
    const from = {
      kind: "tab",
      agent: "claude",
      name: "Fix",
      workspaceId: "bw",
      tabId: "bt",
    };
    const params = { ...tab, text: "run the tests", from };
    await expect(
      serveWith(() => s)({ from: "d", method: "chat.send", params }),
    ).rejects.toMatchObject({ code: 1002 });
    const serve = serveWith(() => s, {
      agents: new AgentGate({ policy: () => "allow" }),
      deviceName: (id) => (id === "d" ? "MacBook" : undefined),
    });
    await expect(
      serve({ from: "d", method: "chat.send", params: { ...params, when: "after" } }),
    ).resolves.toMatchObject({});
    expect(asked[0]?.[1]).toMatchObject({ when: "after", device: "d", from });
    await serve({ from: "d", method: "chat.send", params });
    expect(asked[1]).toEqual([
      "chat.send",
      {
        ...tab,
        text: "run the tests",
        from: { ...from, device: { id: "d", name: "MacBook" } },
      },
    ]);
    await serve({
      from: "d",
      method: "chat.configure",
      params: { ...tab, model: "haiku", from },
    });
    expect(asked.at(-1)?.[1]).not.toHaveProperty("user");
  });

  test("a terminal an agent opens is its; one the user opens from a phone is theirs", async () => {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        return { tabId: "t9" };
      },
    } as unknown as CliServices;
    const from = { kind: "tab", agent: "codex", name: "Plan", workspaceId: "bw", tabId: "bt" };
    const serve = serveWith(() => s, {
      agents: new AgentGate({ policy: () => "allow" }),
      deviceName: (id) => (id === "d" ? "MacBook" : undefined),
    });
    const params = { workspaceId: "w1", command: "make test" };
    await serve({
      from: "d",
      method: "terminal.open",
      params: { ...params, from: { ...from, waits: true } },
    });
    expect(asked.at(-1)?.[1]).toEqual({
      workspaceId: "w1",
      cwd: "/src/app",
      command: "make test",
      placement: { background: true },
      openedBy: { ...from, device: { id: "d", name: "MacBook" } },
    });
    await serve({ from: "phone", method: "terminal.open", params });
    expect(asked.at(-1)?.[1]).not.toHaveProperty("openedBy");
  });

  test.each([
    ["chat.new", { workspaceId: "w1", agent: "codex" }, "chat.open"],
    ["chat.fork", tab, "chat.fork"],
    ["chat.resume", { workspaceId: "w1", agent: "claude", sessionId: "s1" }, "chat.resume"],
    ["worktree.new", { workspaceId: "w1", name: "review", prompt: "", show: false }, "task.create"],
    [
      "worktree.new",
      { workspaceId: "w1", name: "review", prompt: "", show: false, start: { command: "codex" } },
      "task.create",
    ],
  ] as const)("%s records an opener only when relayed from an agent", async (method, params, op) => {
    const base = services();
    const opened = jest.fn(async (_op: string, _args: unknown) => ({
      tabId: "t9",
      start: { agent: "codex" },
    }));
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) =>
        op === "tabs.list" ? base.ui("tabs.list", args) : opened(op, args),
    } as unknown as CliServices;
    const serve = serveWith(() => s, {
      agents: new AgentGate({ policy: () => "allow" }),
      deviceName: () => "MacBook",
      controls: () => ({ chat: true, terminal: true }),
    });
    const sender = { kind: "tab", agent: "codex", name: "Plan", workspaceId: "bw", tabId: "bt" };
    await serve({ from: "d", method, params: { ...params, from: { ...sender, waits: true } } });
    expect(opened).toHaveBeenLastCalledWith(
      op,
      expect.objectContaining({ openedBy: { ...sender, device: { id: "d", name: "MacBook" } } }),
    );
    await serve({ from: "d", method, params });
    expect(opened.mock.lastCall?.[0]).toBe(op);
    expect(opened.mock.lastCall?.[1]).not.toHaveProperty("openedBy");
  });

  test.each([
    ["chat.new", { workspaceId: "w1", agent: "codex" }],
    ["terminal.open", { workspaceId: "w1" }],
    ["chat.send", { ...tab, text: "check the tests" }],
  ] as const)("%s rejects oversized agent caller IDs before asking for consent", async (method, params) => {
    const base = services();
    const ui = jest.fn(base.ui);
    const serve = serveWith(() => ({ ...base, ui }), {
      agents: new AgentGate({ policy: () => "ask" }),
    });
    const from = { kind: "tab", agent: "codex", workspaceId: "bw", tabId: "bt" };
    for (const field of ["workspaceId", "tabId"] as const) {
      await expect(
        serve({
          from: "d",
          method,
          params: { ...params, from: { ...from, [field]: "x".repeat(65) } },
        }),
      ).rejects.toMatchObject({ code: RpcErrorCode.InvalidParams });
    }
    expect(ui).not.toHaveBeenCalled();
  });

  test.each([
    ["allow", "deny", "/remote-control", false, true, false],
    ["ask", "once", "/RC", false, true, true],
    ["ask", "deny", "/remote-control", true, false, true],
    ["deny", "once", "/RC", false, false, false],
    ["allow", "deny", "/RC", true, true, false],
  ] as const)("Remote Control under %s with %s", async (policy, answer, text, wasEnabled, applies, prompts) => {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push([op, args]);
        if (op === "consent.ask") return { answer };
        if (op === "chat.remoteControl") return { enabled: !wasEnabled };
        return {};
      },
    } as unknown as CliServices;
    const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => policy }) });
    const result = serve({
      from: "d",
      method: "chat.send",
      params: { ...tab, text, from: { kind: "tab", workspaceId: "bw", tabId: "bt" } },
    });
    if (applies) await expect(result).resolves.toEqual({ remoteControl: { enabled: !wasEnabled } });
    else await expect(result).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
    expect(asked.filter(([op]) => op === "consent.ask")).toHaveLength(prompts ? 1 : 0);
    expect(asked.filter(([op]) => op === "chat.remoteControl")).toEqual(
      applies ? [["chat.remoteControl", tab]] : [],
    );
    expect(asked.some(([op]) => op === "chat.send")).toBe(false);
  });

  test("sends the images the device attached with it, once, and nothing empty", async () => {
    const { serve, asked } = recording();
    const data = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString("base64");
    const { attachmentId } = (await serve({
      from: "d",
      method: "chat.attach",
      params: { ...tab, mediaType: "image/jpeg", data },
    })) as { attachmentId: string };
    const send = (from: string) =>
      serve({
        from,
        method: "chat.send",
        params: { ...tab, text: "", attachments: [attachmentId] },
      });
    await expect(send("other")).rejects.toMatchObject({ code: -32602 });
    await send("d");
    expect(asked).toEqual([
      ["chat.send", { ...tab, text: "", user: true, images: [{ mediaType: "image/jpeg", data }] }],
    ]);
    await expect(send("d")).rejects.toMatchObject({ code: -32602 });
    await expect(
      serve({ from: "d", method: "chat.send", params: { ...tab, text: "  " } }),
    ).rejects.toMatchObject({
      code: -32602,
      message: expect.stringContaining("text or an attachment"),
    });
  });

  test("sends a file the device uploaded in pieces as a dropped file goes, with an image", async () => {
    const { serve, asked } = recording();
    const csv = Buffer.from("a,b\n1,2\n");
    const { uploadId } = (await serve({
      from: "d",
      method: "chat.upload.begin",
      params: { ...tab, name: "data.csv", size: csv.length, mediaType: "text/csv" },
    })) as { uploadId: string };
    const chunk = (from: string, offset: number, bytes: Buffer) =>
      serve({
        from,
        method: "chat.upload.chunk",
        params: { uploadId, offset, data: bytes.toString("base64") },
      });
    await expect(chunk("other", 0, csv)).rejects.toMatchObject({ code: -32602 });
    await chunk("d", 0, csv.subarray(0, 3));
    await chunk("d", 3, csv.subarray(3));
    const { attachmentId: file } = (await serve({
      from: "d",
      method: "chat.upload.end",
      params: { uploadId },
    })) as { attachmentId: string };
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString("base64");
    const { attachmentId: image } = (await serve({
      from: "d",
      method: "chat.attach",
      params: { ...tab, mediaType: "image/jpeg", data: jpeg },
    })) as { attachmentId: string };
    await serve({
      from: "d",
      method: "chat.send",
      params: { ...tab, text: "look", attachments: [file, image] },
    });
    expect(asked).toEqual([
      [
        "chat.send",
        {
          ...tab,
          text: "look",
          user: true,
          images: [{ mediaType: "image/jpeg", data: jpeg }],
          files: [{ name: "data.csv", data: csv.toString("base64") }],
        },
      ],
    ]);
  });

  test("refuses an upload out of order, of another size, or for no chat", async () => {
    const { serve } = recording();
    const begin = async () =>
      (
        (await serve({
          from: "d",
          method: "chat.upload.begin",
          params: { ...tab, name: "a.bin", size: 8 },
        })) as { uploadId: string }
      ).uploadId;
    const late = await begin();
    await expect(
      serve({
        from: "d",
        method: "chat.upload.chunk",
        params: { uploadId: late, offset: 4, data: Buffer.alloc(4).toString("base64") },
      }),
    ).rejects.toMatchObject({ code: -32602, message: expect.stringContaining("in order") });
    const short = await begin();
    await serve({
      from: "d",
      method: "chat.upload.chunk",
      params: { uploadId: short, offset: 0, data: Buffer.alloc(4).toString("base64") },
    });
    await expect(
      serve({ from: "d", method: "chat.upload.end", params: { uploadId: short } }),
    ).rejects.toMatchObject({ code: -32602, message: expect.stringContaining("8 bytes") });
    await expect(
      serve({
        from: "d",
        method: "chat.upload.begin",
        params: { workspaceId: "w1", tabId: "nope", name: "a.bin", size: 8 },
      }),
    ).rejects.toMatchObject({ code: 1001 });
  });

  test("an image of the chat, small enough for a frame, and NotFound for none", async () => {
    const base = services();
    const asked: unknown[] = [];
    const s = {
      ...base,
      ui: async (
        op: string,
        args: { workspaceId: string; ref?: { index: number }; ifVersion?: string },
      ) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        asked.push(args);
        if (args.ref?.index === 9) throw new Error("no such image in that tab");
        if (args.ifVersion === "v1") {
          return { mediaType: "image/png", data: "", version: "v1", notModified: true };
        }
        return { mediaType: "image/png", data: "AAAA" };
      },
    } as unknown as CliServices;
    const serve = serveWith(() => s);
    const ref = { kind: "user", itemKey: "k1", index: 0 };
    expect(await serve({ from: "d", method: "chat.image", params: { ...tab, ref } })).toEqual({
      mediaType: "image/png",
      data: "AAAA",
    });
    expect(asked[0]).toMatchObject({ ref, maxChars: expect.any(Number) });
    expect(asked[0]).not.toHaveProperty("maxEdge");
    expect(asked[0]).not.toHaveProperty("versioned");
    await serve({ from: "d", method: "chat.image", params: { ...tab, ref, maxEdge: 320 } });
    expect(asked[1]).toMatchObject({ ref, maxEdge: 320 });
    expect(
      await serve({
        from: "d",
        method: "chat.image",
        params: { ...tab, ref, maxEdge: 320, ifVersion: "v1" },
      }),
    ).toEqual({ mediaType: "image/png", data: "", version: "v1", notModified: true });
    expect(asked[2]).toMatchObject({ ref, maxEdge: 320, ifVersion: "v1" });
    await expect(
      serve({
        from: "d",
        method: "chat.image",
        params: { ...tab, ref: { ...ref, index: 9 }, ifVersion: "v1" },
      }),
    ).rejects.toMatchObject({ code: 1001 });
    await expect(
      serve({
        from: "d",
        method: "chat.image",
        params: { ...tab, tabId: "removed", ref, ifVersion: "v1" },
      }),
    ).rejects.toMatchObject({ code: 1001 });
    expect(asked).toHaveLength(4);
  });

  test("answers the request it names, with a question's answers or a stop", async () => {
    const { serve, asked } = recording();
    await serve({
      from: "d",
      method: "chat.answer",
      params: { ...tab, requestId: "r1", decision: "allow", updatedInput: { answers: { q: "a" } } },
    });
    await serve({
      from: "d",
      method: "chat.answer",
      params: { ...tab, requestId: "r2", decision: "deny", message: "no", stop: true },
    });
    expect(asked).toEqual([
      [
        "chat.answer",
        { ...tab, decision: "allow", expect: "r1", updatedInput: { answers: { q: "a" } } },
      ],
      ["chat.answer", { ...tab, decision: "deny", expect: "r2", message: "no", stop: true }],
    ]);
  });

  test("keeps the suggestions the user picked with an allow, and none with a denial", async () => {
    const { serve, asked } = recording();
    await serve({
      from: "d",
      method: "chat.answer",
      params: { ...tab, requestId: "r1", decision: "allow", always: [0, 2] },
    });
    await serve({
      from: "d",
      method: "chat.answer",
      params: { ...tab, requestId: "r2", decision: "deny", always: [0] },
    });
    expect(asked).toEqual([
      ["chat.answer", { ...tab, decision: "allow", expect: "r1", always: [0, 2] }],
      ["chat.answer", { ...tab, decision: "deny", expect: "r2" }],
    ]);
  });

  test("a plan's approval goes with the mode it goes on in, and a denial without (0.13.0)", async () => {
    const { serve, asked } = recording();
    await serve({
      from: "d",
      method: "chat.answer",
      params: { ...tab, requestId: "r1", decision: "allow", planMode: "acceptEdits" },
    });
    await serve({
      from: "d",
      method: "chat.answer",
      params: { ...tab, requestId: "r2", decision: "deny", planMode: "default" },
    });
    expect(asked).toEqual([
      ["chat.answer", { ...tab, decision: "allow", expect: "r1", planMode: "acceptEdits" }],
      ["chat.answer", { ...tab, decision: "deny", expect: "r2" }],
    ]);
  });

  test("opens a chat in the workspace's folder, behind what this computer shows", async () => {
    const { serve, asked } = recording();
    const opened = await serve({
      from: "d",
      method: "chat.new",
      params: { workspaceId: "w2", agent: "codex", prompt: "review" },
    });
    expect(opened).toEqual({ tabId: "t9" });
    expect(asked).toEqual([
      [
        "chat.open",
        {
          workspaceId: "w2",
          agent: "codex",
          cwd: "/src/app-feat",
          prompt: "review",
          placement: { background: true },
          user: true,
        },
      ],
    ]);
  });

  test("opens one in a folder of the workspace, with a mode and a profile, and nowhere else", async () => {
    const { serve, asked } = recording();
    await serve({
      from: "d",
      method: "chat.new",
      params: {
        workspaceId: "w2",
        agent: "claude",
        folder: "packages/ui/",
        permissionMode: "acceptEdits",
        profile: "Work",
      },
    });
    expect(asked[0]?.[1]).toMatchObject({
      cwd: "/src/app-feat/packages/ui",
      settings: { mode: "acceptEdits" },
      profile: "Work",
      user: true,
    });
    for (const folder of ["../other", "/etc"]) {
      await expect(
        serve({
          from: "d",
          method: "chat.new",
          params: { workspaceId: "w2", agent: "claude", folder },
        }),
      ).rejects.toMatchObject({ code: 1002 });
    }
  });

  test("lists profile names and defaults without configuration paths", async () => {
    const profiles = [
      { id: "p", name: "Work", agent: "codex", isDefault: false, workspaceDefault: true },
    ];
    const { serve, asked } = recording(undefined, {
      "chat.profiles": {
        profiles: [
          { ...profiles[0], path: "/private/work-profile", email: "private@example.test" },
        ],
      },
    });
    await expect(
      serve({ from: "d", method: "profiles.list", params: { agent: "codex" } }),
    ).resolves.toEqual({ profiles });
    expect(asked).toEqual([["chat.profiles", { agent: "codex" }]]);
  });

  test("lists a profile's connection only when asked, with hasKey and never the key", async () => {
    const secret = "sk-qa-REMOTESECRET-77";
    const gateway = {
      id: "claude-gw",
      agent: "claude" as const,
      name: "Gateway",
      color: "rose",
      dir: "/private/claude-gw",
      env: { PRIVATE_TOKEN: secret },
      connection: {
        method: "custom" as const,
        baseUrl: `http://qa:pa55word@127.0.0.1:9?key=${secret}#frag-zz9q`,
        auth: "x-api-key" as const,
        models: [
          { id: "glm-5.4", contextWindow: 400000 },
          { id: "k3.1-pro", reasoning: "high" as const },
        ],
        defaultModel: "glm-5.4",
        contextWindow: 400000,
        advanced: { timeoutMs: 600000, headers: { "X-Org": secret } },
      },
    };
    const base = services();
    const keyAsked: string[] = [];
    const s = {
      ...base,
      ui: async () => ({
        profiles: [
          { id: "claude-default", name: "default", agent: "claude", isDefault: true },
          { id: "claude-gw", name: "Gateway", agent: "claude", isDefault: false, path: "/private" },
        ],
      }),
      profileConnections: {
        config: () => ({ profiles: [gateway], rules: [], defaults: {} }),
        keyPresent: async (profile: { id: string }) => {
          keyAsked.push(profile.id);
          return profile.id === "claude-gw";
        },
      },
    } as unknown as CliServices;
    const serve = serveWith(() => s);
    const plain = await serve({ from: "d", method: "profiles.list", params: {} });
    expect(JSON.stringify(plain)).not.toContain("connection");
    expect(keyAsked).toEqual([]);
    const shown = await serve({
      from: "d",
      method: "profiles.list",
      params: { connection: true, profile: "gateway" },
    });
    expect(shown).toEqual({
      profiles: [
        {
          id: "claude-gw",
          name: "Gateway",
          agent: "claude",
          isDefault: false,
          color: "rose",
          connection: {
            method: "custom",
            baseUrl: "http://127.0.0.1:9/?key=***",
            baseUrlRedacted: true,
            auth: "x-api-key",
            models: [
              { id: "glm-5.4", contextWindow: 400000 },
              { id: "k3.1-pro", reasoning: "high" },
            ],
            defaultModel: "glm-5.4",
            contextWindow: 400000,
            advanced: { timeoutMs: 600000, headers: ["X-Org"] },
          },
          hasKey: true,
        },
      ],
    });
    for (const hidden of ["REMOTESECRET", "/private", "pa55word", "qa:", "zz9q"]) {
      expect(JSON.stringify(shown)).not.toContain(hidden);
    }
    expect(servesWith(false)).toContain("profiles.connection");
  });

  test("opens a chat with the model and effort asked, saying when they could not be set", async () => {
    const asked: [string, unknown][] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        asked.push([op, args]);
        return { tabId: "t9", error: 'claude has no model "gpt"' };
      },
    } as unknown as CliServices;
    const opened = await serveWith(() => s)({
      from: "d",
      method: "chat.new",
      params: { workspaceId: "w2", agent: "claude", prompt: "hi", model: "haiku", effort: "low" },
    });
    expect(opened).toEqual({ tabId: "t9", error: 'claude has no model "gpt"' });
    expect(asked[0]?.[1]).toMatchObject({ settings: { model: "haiku", effort: "low" } });
  });

  test("stops and closes only a chat; the app refusing is unavailable", async () => {
    const { serve, asked } = recording();
    await serve({ from: "d", method: "chat.interrupt", params: tab });
    await serve({ from: "d", method: "chat.close", params: tab });
    expect(asked).toEqual([
      ["chat.interrupt", tab],
      ["tab.close", { ...tab, force: false }],
    ]);
    await expect(
      serve({ from: "d", method: "chat.close", params: { workspaceId: "w1", tabId: "t2" } }),
    ).rejects.toMatchObject({ code: 1001 });
    await expect(
      recording("it has no turn to stop").serve({
        from: "d",
        method: "chat.interrupt",
        params: tab,
      }),
    ).rejects.toMatchObject({ code: 1003, message: "it has no turn to stop" });
  });
});

describe("serving what goes in a frame", () => {
  test("a chat page too large for a frame is read again with fewer items", async () => {
    const limits: number[] = [];
    const base = services();
    const big = "x".repeat(150_000);
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string; limit?: number }) => {
        if (op === "tabs.list") return base.ui("tabs.list", args);
        const n = args.limit ?? 0;
        limits.push(n);
        return {
          start: 0,
          total: n,
          items: Array.from({ length: n }, (_, i) => ({
            kind: "shell",
            key: `k${i}`,
            command: big,
          })),
        };
      },
    } as unknown as CliServices;
    const page = (await serveWith(() => s)({
      from: "d",
      method: "chat.read",
      params: { workspaceId: "w1", tabId: "t1", limit: 20 },
    })) as { items: unknown[] };
    expect(limits).toEqual([20, 10, 5]);
    expect(page.items).toHaveLength(5);
  });

  test("a terminal's text too large for a frame keeps its end", async () => {
    const base = services();
    const text = `${"a".repeat(2_000_000)}THE END`;
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) =>
        op === "tabs.list" ? base.ui("tabs.list", args) : { text },
    } as unknown as CliServices;
    const read = (await serveWith(() => s)({
      from: "d",
      method: "terminal.read",
      params: { workspaceId: "w1", tabId: "t2" },
    })) as { text: string };
    expect(read.text.endsWith("THE END")).toBe(true);
    expect(read.text.length).toBeLessThan(800_000);
  });
});

describe("serving the sessions' changes", () => {
  const event = (seq: number, message = "done") => ({
    seq,
    at: seq * 10,
    workspaceId: "w1",
    tabId: "t1",
    title: "Fix",
    kind: "claude",
    agent: "claude",
    from: "running",
    to: "done",
    phase: "done",
    message,
    goal: { condition: "x", status: "active", from: null },
  });
  function reading(events: ReturnType<typeof event>[], more = false) {
    const asked: unknown[] = [];
    const s = {
      ...services(),
      ui: async (op: string, args: unknown) => {
        asked.push([op, args]);
        return { events, cursor: events.at(-1)?.seq ?? 0, more };
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }

  test("as nexus events lists them, each message in a line", async () => {
    const { serve, asked } = reading([event(1, "first\nsecond")]);
    expect(await serve({ from: "d", method: "events.read", params: { since: 0 } })).toEqual({
      events: [
        {
          seq: 1,
          at: 10,
          workspaceId: "w1",
          tabId: "t1",
          title: "Fix",
          kind: "claude",
          agent: "claude",
          from: "running",
          to: "done",
          message: "first second",
        },
      ],
      cursor: 1,
      more: false,
    });
    expect(asked).toEqual([["events.read", { since: 0, limit: 100 }]]);
  });

  test("as many as go in a frame: the first after `since`, else the last", async () => {
    const many = Array.from({ length: 500 }, (_, i) => ({
      ...event(i + 1, "x".repeat(500)),
      title: "t".repeat(2000),
    }));
    const after = (await reading(many).serve({
      from: "d",
      method: "events.read",
      params: { since: 0, limit: 500 },
    })) as { events: { seq: number }[]; more: boolean };
    expect(after.events.length).toBeLessThan(500);
    expect(after.events[0]?.seq).toBe(1);
    expect(after.more).toBe(true);
    const last = (await reading(many).serve({
      from: "d",
      method: "events.read",
      params: { limit: 500 },
    })) as { events: { seq: number }[]; more: boolean };
    expect(last.events.at(-1)?.seq).toBe(500);
    expect(last.more).toBe(false);
  });
});

describe("receiver-side checks on peer writes", () => {
  const from = { kind: "tab", workspaceId: "caller", tabId: "source" } as const;
  const worktree = { workspaceId: "w2", from, force: false, deleteBranch: false };
  const terminal = { workspaceId: "w1", tabId: "t2", from };

  test("an approval after disconnect does not remove a worktree", async () => {
    let connected = true;
    const calls: string[] = [];
    const base = services();
    const s = {
      ...base,
      ui: async (op: string, args: { workspaceId: string }) => {
        calls.push(op);
        if (op === "consent.ask") {
          connected = false;
          return { answer: "once" };
        }
        return base.ui("tabs.list", args);
      },
    } as CliServices;
    const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => "ask" }) });
    await expect(
      serve({
        from: "d",
        method: "worktree.remove",
        params: worktree,
        isCurrent: () => connected,
      }),
    ).rejects.toThrow("requesting device left");
    expect(calls).toEqual(["consent.ask"]);
  });

  test("worktree removal uses the running terminal state on the host", async () => {
    const base = services();
    const calls: string[] = [];
    const s = {
      ...base,
      hasRunningTerminals: (id: string) => id === "w2",
      ui: async (op: string, args: { workspaceId: string }) => {
        calls.push(op);
        return op === "tabs.list" ? base.ui("tabs.list", args) : {};
      },
    } as CliServices;
    let allowTerminal = false;
    const serve = serveWith(() => s, {
      agents: new AgentGate({ policy: () => "allow" }),
      controls: () => ({ chat: true, terminal: allowTerminal }),
    });
    const remove = () => serve({ from: "d", method: "worktree.remove", params: worktree });
    await expect(remove()).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
    expect(calls).toEqual(["tabs.list"]);
    allowTerminal = true;
    await expect(remove()).resolves.toEqual({});
    expect(calls).toEqual(["tabs.list", "task.remove"]);
  });

  test.each([
    "AskUserQuestion",
    "ExitPlanMode",
  ])("an agent cannot answer %s in the terminal or type into it", async (tool) => {
    const base = services();
    const calls: string[] = [];
    const s = {
      ...base,
      claudeAsks: () => [{ id: "ask", tool, target: "", since: 1 }],
      answerClaudeAsk: async () => {
        calls.push("answer");
        return true;
      },
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "terminal.input") calls.push(op);
        return base.ui("tabs.list", args);
      },
    } as CliServices;
    const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => "allow" }) });
    await expect(
      serve({
        from: "d",
        method: "terminal.answer",
        params: { ...terminal, requestId: "ask", decision: "allow" },
      }),
    ).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
    await expect(
      serve({
        from: "d",
        method: "terminal.input",
        params: { ...terminal, text: "answer", enter: true },
      }),
    ).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
    expect(calls).toEqual([]);
  });
});

describe("chat.runRead", () => {
  const page = {
    status: { agent: "claude", state: "idle" },
    start: 0,
    total: 1,
    items: [{ kind: "user", key: "u1", text: "review it" }],
    tools: {},
    tasks: {},
    agentItems: {},
  };
  function runServices(answer: unknown = page, run: Partial<AgentRun> = {}, keeps = false) {
    const base = services();
    const asked: [string, unknown][] = [];
    const s = {
      ...base,
      claudeAgents: {
        list: (_ws: string, tab: string) =>
          tab === "t1"
            ? [agentRun({ id: "run-1", kind: "print", ...run }), agentRun({ id: "sub-1" })]
            : tab === "t4"
              ? [agentRun({ id: "run-4", kind: "print" })]
              : [],
        stop: async () => false,
        keepsSession: () => keeps,
      },
      ui: async (op: string, args: { workspaceId: string }) => {
        if (op === "chat.runPage") {
          asked.push([op, args]);
          return answer;
        }
        return base.ui(op as "tabs.list", args);
      },
    } as unknown as CliServices;
    return { s, asked };
  }
  const tab = { workspaceId: "w1", tabId: "t1" };

  test("reads a run of the chat's by its id, a page as the chat's own", async () => {
    const { s, asked } = runServices();
    const serve = serveWith(() => s);
    const got = await serve({
      from: "d",
      method: "chat.runRead",
      params: { ...tab, runId: "run-1", before: 40, limit: 20 },
    });
    expect(got).toEqual(page);
    expect(asked).toEqual([["chat.runPage", { ...tab, runId: "run-1", before: 40, limit: 20 }]]);
  });

  test.each([
    ["another chat's run", "run-4"],
    ["a subagent", "sub-1"],
    ["an unknown run", "run-9"],
  ])("finds no %s there, and reads nothing", async (_name, runId) => {
    const { s, asked } = runServices();
    const serve = serveWith(() => s);
    await expect(
      serve({ from: "d", method: "chat.runRead", params: { ...tab, runId } }),
    ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
    expect(asked).toEqual([]);
  });

  test("a run that keeps no session is not found", async () => {
    const { s } = runServices(null);
    const serve = serveWith(() => s);
    await expect(
      serve({ from: "d", method: "chat.runRead", params: { ...tab, runId: "run-1" } }),
    ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
  });

  test("a run going on that keeps a session has none to read yet: asked for again", async () => {
    const read = (run: Partial<AgentRun>, keeps: boolean) =>
      serveWith(() => runServices(null, run, keeps).s)({
        from: "d",
        method: "chat.runRead",
        params: { ...tab, runId: "run-1" },
      });
    await expect(read({ end: undefined }, true)).rejects.toMatchObject({
      code: RpcErrorCode.Unavailable,
    });
    await expect(read({ end: 200 }, true)).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
    await expect(read({ end: undefined }, false)).rejects.toMatchObject({
      code: RpcErrorCode.NotFound,
    });
  });

  test("a tab that is no chat has no runs to read", async () => {
    const { s, asked } = runServices();
    const serve = serveWith(() => s);
    await expect(
      serve({
        from: "d",
        method: "chat.runRead",
        params: { workspaceId: "w1", tabId: "t2", runId: "run-1" },
      }),
    ).rejects.toThrow();
    expect(asked).toEqual([]);
  });

  test("an agent reads it as it reads the chat: unasked, and not where agents are off", async () => {
    const by = { name: "claude", workspace: "w9", tab: "t9" };
    for (const policy of ["ask", "allow"] as const) {
      const { s, asked } = runServices();
      const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => policy }) });
      await serve({
        from: "d",
        method: "chat.runRead",
        params: { ...tab, runId: "run-1", from: by },
      });
      expect(asked.map(([op]) => op)).toEqual(["chat.runPage"]);
    }
    const { s, asked } = runServices();
    const serve = serveWith(() => s, { agents: new AgentGate({ policy: () => "deny" }) });
    await expect(
      serve({ from: "d", method: "chat.runRead", params: { ...tab, runId: "run-1", from: by } }),
    ).rejects.toMatchObject({ code: RpcErrorCode.Forbidden });
    expect(asked).toEqual([]);
  });

  test("it is asked under the chat.read capability", () => {
    expect(RPC_METHODS["chat.runRead"].capability).toBe("chat.read");
  });
});

describe("a run's tool calls and images", () => {
  const tab = { workspaceId: "w1", tabId: "t1" };
  const tool = {
    id: "tu1",
    name: "Bash",
    input: {},
    status: "done",
    parentToolUseId: null,
    result: { text: "ran", isError: false, images: [] },
  };
  function runServices(
    answer: (op: string, args: Record<string, unknown>) => unknown,
    run: Partial<AgentRun> = {},
    keeps = false,
  ) {
    const base = services();
    const asked: [string, Record<string, unknown>][] = [];
    const s = {
      ...base,
      claudeAgents: {
        list: (_ws: string, tab: string) =>
          tab === "t1"
            ? [agentRun({ id: "run-1", kind: "print", ...run }), agentRun({ id: "sub-1" })]
            : tab === "t4"
              ? [agentRun({ id: "run-4", kind: "print" })]
              : [],
        stop: async () => false,
        keepsSession: () => keeps,
      },
      ui: async (op: string, args: Record<string, unknown> & { workspaceId: string }) => {
        if (op === "tabs.list") return base.ui(op, args);
        asked.push([op, args]);
        return answer(op, args);
      },
    } as unknown as CliServices;
    return { serve: serveWith(() => s), asked };
  }
  const ref = { kind: "tool", toolUseId: "tu1", index: 0 } as const;

  test("finds a tool call and an image in the run it names", async () => {
    const { serve, asked } = runServices((op) =>
      op === "chat.image" ? { mediaType: "image/png", data: "AAAA" } : tool,
    );
    expect(
      await serve({
        from: "d",
        method: "chat.tool",
        params: { ...tab, toolUseId: "tu1", runId: "run-1" },
      }),
    ).toMatchObject({ id: "tu1", result: { text: "ran" } });
    expect(
      await serve({ from: "d", method: "chat.image", params: { ...tab, ref, runId: "run-1" } }),
    ).toEqual({ mediaType: "image/png", data: "AAAA" });
    expect(asked.map(([op, args]) => [op, args.runId])).toEqual([
      ["chat.toolCall", "run-1"],
      ["chat.image", "run-1"],
    ]);
  });

  test("without a run, looks in the chat as before", async () => {
    const { serve, asked } = runServices((op) =>
      op === "chat.image" ? { mediaType: "image/png", data: "AAAA" } : tool,
    );
    await serve({ from: "d", method: "chat.tool", params: { ...tab, toolUseId: "tu1" } });
    await serve({ from: "d", method: "chat.image", params: { ...tab, ref } });
    expect(asked.map(([op]) => op)).toEqual(["chat.toolCall", "chat.image"]);
    for (const [, args] of asked) expect(args).not.toHaveProperty("runId");
  });

  test("the CLI's form of a call names the run too", async () => {
    const { serve, asked } = runServices(() => ({
      i: 3,
      toolUseId: "tu1",
      name: "Bash",
      status: "done",
      input: {},
      result: { text: "ran", isError: false },
    }));
    expect(
      await serve({
        from: "d",
        method: "chat.tool",
        params: { ...tab, toolUseId: "3", runId: "run-1", cli: true },
      }),
    ).toMatchObject({ id: "tu1", index: 3 });
    expect(asked).toEqual([["chat.tool", { ...tab, ref: "3", runId: "run-1" }]]);
  });

  test.each([
    ["another chat's run", "run-4"],
    ["a subagent", "sub-1"],
    ["an unknown run", "run-9"],
  ])("finds nothing in %s, and reads nothing", async (_name, runId) => {
    const { serve, asked } = runServices(() => tool);
    await expect(
      serve({ from: "d", method: "chat.tool", params: { ...tab, toolUseId: "tu1", runId } }),
    ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
    await expect(
      serve({ from: "d", method: "chat.image", params: { ...tab, ref, runId } }),
    ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
    expect(asked).toEqual([]);
  });

  test("a call or image the run does not hold is not found", async () => {
    const { serve } = runServices((op) => {
      throw new Error(
        op === "chat.image" ? "no such image in that run" : "no tool call tu9 in that run",
      );
    });
    await expect(
      serve({
        from: "d",
        method: "chat.tool",
        params: { ...tab, toolUseId: "tu9", runId: "run-1" },
      }),
    ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
    await expect(
      serve({ from: "d", method: "chat.image", params: { ...tab, ref, runId: "run-1" } }),
    ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
  });

  test("a run with no session to read answers as chat.runRead does", async () => {
    const read = (run: Partial<AgentRun>, keeps: boolean, method: "chat.tool" | "chat.image") =>
      runServices(
        () => {
          throw new Error("no session of run run-1 to read");
        },
        run,
        keeps,
      ).serve({
        from: "d",
        method,
        params:
          method === "chat.tool"
            ? { ...tab, toolUseId: "tu1", runId: "run-1" }
            : { ...tab, ref, runId: "run-1" },
      });
    for (const method of ["chat.tool", "chat.image"] as const) {
      await expect(read({ end: undefined }, true, method)).rejects.toMatchObject({
        code: RpcErrorCode.Unavailable,
      });
      await expect(read({ end: 200 }, true, method)).rejects.toMatchObject({
        code: RpcErrorCode.NotFound,
      });
    }
  });

  test("they stay under the chat.read capability", () => {
    expect(RPC_METHODS["chat.tool"].capability).toBe("chat.read");
    expect(RPC_METHODS["chat.image"].capability).toBe("chat.read");
  });
});
