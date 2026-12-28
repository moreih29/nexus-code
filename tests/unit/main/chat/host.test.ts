import { describe, expect, jest, mock, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ATTACH_ROOM_BYTES,
  ATTACH_UNUSED_MS,
  ChatHost,
  type ChatHostOptions,
  type ChatWorkspaceManager,
} from "../../../../src/main/features/chat/host";
import {
  claudeInstructionLaunchState,
  instructionsFor,
} from "../../../../src/main/features/chat/instructions";
import {
  APPEND_PROMPT_FILE_FROM,
  CLAUDE_TAB_ARGS,
  CLAUDE_TAB_PROMPT,
  claudeCommandArgs,
  claudeTabArgs,
  claudeTabEnv,
  codexTabEnv,
  escapeWindowsArg,
  gitBashPath,
  parseClaudeVersion,
  THINKING_DISPLAY_FROM,
  takesAppendPromptFile,
  takesThinkingDisplay,
  WINDOWS_COMMAND_LINE_MAX,
  windowsCommandLineLength,
  windowsCommandLineTooLong,
} from "../../../../src/main/features/chat/launch";
import { SessionActivityLog } from "../../../../src/main/features/claude/session-activity";
import { sessionAgents } from "../../../../src/main/features/remote/serving/sessions";
import type {
  AgentCallOptions,
  AgentChannel,
  ChannelEventCallback,
  ChannelLifecycleCallback,
  ChannelLifecycleEvent,
} from "../../../../src/main/infra/agent/channel";
import { liveAgents } from "../../../../src/renderer/services/agent-sessions/agents";
import type { CustomConnection } from "../../../../src/shared/agent-profiles/connection";
import type { AgentProfile } from "../../../../src/shared/agent-profiles/profiles";
import { ipcContract } from "../../../../src/shared/ipc/contract";
import { WorkspaceMetaSchema } from "../../../../src/shared/types/workspace";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TAB = "11111111-1111-4111-8111-111111111111";

class FakeChannel implements AgentChannel {
  readonly ready = Promise.resolve();
  readonly calls: Array<{ method: string; params: unknown }> = [];
  found: { path: string; envPath?: string } = {
    path: "/home/u/.local/bin/claude",
    envPath: "/home/u/.local/bin:/usr/bin",
  };
  versionOutput = "2.1.318 (Claude Code)\n";
  versionWait?: Promise<void>;
  transcriptPageError?: string;
  attachRootAnswer: unknown = {};
  listed: Array<{ workspaceId: string; tabId: string }> = [];
  settings: { text: string | null; changedBy: string[] } = { text: null, changedBy: [] };
  historySlotsAnswer: unknown = {};
  attachRootError?: string;
  readonly failures = new Map<string, string>();
  private readonly listeners = new Map<string, Set<ChannelEventCallback>>();
  private readonly lifecycle = new Set<ChannelLifecycleCallback>();

  async call<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (method === "chat.list") return { sessions: this.listed } as T;
    this.calls.push({ method, params });
    const failure = this.failures.get(method);
    if (failure) throw Object.assign(new Error(`${method} failed`), { code: failure });
    if (method === "lsp.findBinary") return this.found as T;
    if (method === "chat.exec") {
      await this.versionWait;
      return { code: 0, stdout: this.versionOutput, stderr: "" } as T;
    }
    if (method === "chat.start") return { pid: 42 } as T;
    if (method === "chat.writeCodexCatalog")
      return "/home/u/.nexus-code/run/codex-catalogs/catalog.json" as T;
    if (method === "chat.transcriptPage" && this.transcriptPageError) {
      throw Object.assign(new Error("transcript page failed"), { code: this.transcriptPageError });
    }
    if (method === "chat.claudeSettings") return { text: this.settings.text } as T;
    if (method === "chat.writeClaudeSettings") {
      const theirs = this.settings.changedBy.shift();
      this.settings.text = theirs ?? (params as { text: string }).text;
      return { saved: theirs === undefined } as T;
    }
    if (method === "chat.transcript") return { found: true, lines: [] } as T;
    if (method === "chat.historySlots") return this.historySlotsAnswer as T;
    if (method === "chat.attachRoot") {
      if (this.attachRootError) {
        throw Object.assign(new Error("attach root failed"), { code: this.attachRootError });
      }
      return this.attachRootAnswer as T;
    }
    return {} as T;
  }
  fire(): void {}
  on(event: string, cb: ChannelEventCallback): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(cb);
    return () => set?.delete(cb);
  }
  onLifecycle(cb: ChannelLifecycleCallback): () => void {
    this.lifecycle.add(cb);
    return () => this.lifecycle.delete(cb);
  }
  emit(event: string, payload: unknown): void {
    for (const cb of this.listeners.get(event) ?? []) cb(payload);
  }
  emitLifecycle(event: ChannelLifecycleEvent): void {
    for (const cb of Array.from(this.lifecycle)) cb(event);
  }
  dispose(): void {}
}

function setup(
  overrides: Partial<ChatWorkspaceManager> = {},
  agentContext?: ChatHostOptions["agentContext"],
  onTaskEvent?: ChatHostOptions["onTaskEvent"],
  profile?: ChatHostOptions["profile"],
  options: Partial<ChatHostOptions> = {},
) {
  const channel = new FakeChannel();
  const events: Array<{ event: string; args: unknown }> = [];
  const status: string[] = [];
  let providerReady: ((id: string) => void) | undefined;
  const manager: ChatWorkspaceManager = {
    getAgentChannel: async () => channel,
    tryGetAgentChannel: async () => channel,
    onProviderReady: (listener) => {
      providerReady = listener;
      return () => {};
    },
    getSpawnHookInfo: async () => ({ socketPath: "/tmp/h.sock", token: "tok" }),
    getWrapperBinDir: () => "/home/u/.nexus-code/bin",
    getWrapperAgentBin: () => "/home/u/.nexus-code/bin/agent",
    getWrapperShimDir: () => "/home/u/.nexus-code/shim/ws",
    isLocal: () => false,
    ...overrides,
  };
  const host = new ChatHost({
    workspaceManager: manager,
    agentContext,
    onTaskEvent,
    profile,
    broadcast: (event, args) => events.push({ event, args }),
    onTurnResult: (ws, tab, result) => status.push(`${result.outcome} ${ws} ${tab}`),
    onProgramExit: (ws, tab) => status.push(`exit ${ws} ${tab}`),
    ...options,
  });
  return { channel, events, status, host, providerReady: (id: string) => providerReady?.(id) };
}

test.each([
  ["unsupported-method", undefined, true],
  ["unsupported-method", "snapshot-cursor", false],
  ["server.request-failed", undefined, false],
  ["transport.timeout", undefined, false],
] as const)("transcript page fallback with %s and cursor %s", async (code, cursor, fallback) => {
  const { host, channel } = setup();
  channel.transcriptPageError = code;
  const page = host.transcriptPage(WS, "session-id", undefined, { cursor });
  if (fallback) {
    expect(await page).toEqual({ found: true, lines: [], truncated: false });
    expect(channel.calls.map((call) => call.method)).toEqual([
      "chat.transcriptPage",
      "chat.transcript",
    ]);
  } else {
    await expect(page).rejects.toMatchObject({ code });
    expect(channel.calls.map((call) => call.method)).toEqual(["chat.transcriptPage"]);
  }
});

const flushed = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a run's transcript", () => {
  const RUN = "run-1";
  type Source = ReturnType<NonNullable<ChatHostOptions["printRunSource"]>>;
  const CODEX_RUN: Source = {
    program: "codex",
    running: false,
    sessionId: "th-1",
    home: "/home/u/.codex-work",
    cwd: "/repo",
  };
  function runSetup(source: Source, reached = true) {
    let up = reached;
    let dialed = 0;
    let channel: FakeChannel | undefined;
    const made = setup(
      {
        peekAgentChannel: async () => (up ? (channel ?? null) : null),
        getAgentChannel: async () => {
          dialed += 1;
          if (!channel) throw new Error("no channel");
          return channel;
        },
        tryGetAgentChannel: async () => {
          dialed += 1;
          return up ? (channel ?? null) : null;
        },
      },
      undefined,
      undefined,
      undefined,
      {
        printRunSource: (ws, tab, run) =>
          ws === WS && tab === TAB && run === RUN ? source : undefined,
      },
    );
    channel = made.channel;
    made.channel.found = { path: "/usr/bin/codex" };
    const closes = () =>
      made.channel.calls
        .filter((call) => call.method === "chat.close")
        .map((call) => (call.params as { tabId: string }).tabId);
    const reader = async () => {
      const started = await made.host.startPrintRunReader(WS, TAB, RUN);
      if (!started.ok) throw new Error(`not started: ${started.reason}`);
      return started.readerTabId;
    };
    return {
      ...made,
      dialed: () => dialed,
      closes,
      reader,
      drop: () => {
        up = false;
      },
    };
  }
  async function openSetup(source: Source = CODEX_RUN) {
    const made = runSetup(source);
    await made.host.start(WS, TAB, "/repo", {});
    made.channel.calls.length = 0;
    return made;
  }

  test("is read where the run's own start said, by its session", async () => {
    const { host, channel } = runSetup({
      program: "claude",
      running: true,
      sessionId: "sess-0001",
      home: "/home/u/.claude-work",
    });
    await host.printRunTranscript(WS, TAB, RUN, 120);
    expect(channel.calls.filter((call) => call.method === "chat.runTranscript")).toEqual([
      {
        method: "chat.runTranscript",
        params: { sessionId: "sess-0001", configDir: "/home/u/.claude-work", from: 120 },
      },
    ]);
  });

  test.each([
    ["another tab's run", "22222222-2222-4222-8222-222222222222", RUN, undefined],
    ["an unknown run", TAB, "run-9", undefined],
    ["a codex exec run", TAB, RUN, { program: "codex", sessionId: "th-1", home: "/c" }],
    ["a run that told no session", TAB, RUN, { program: "claude", home: "/c" }],
    ["a run that keeps no session", TAB, RUN, { program: "claude", sessionId: "sess-0001" }],
  ] as const)("is not read for %s", async (_name, tab, run, source) => {
    const { host, channel } = runSetup(source ? { running: false, ...source } : undefined);
    expect(await host.printRunTranscript(WS, tab, run, undefined)).toEqual({
      found: false,
      lines: [],
      next: 0,
      reset: false,
      truncated: false,
    });
    expect(channel.calls.some((call) => call.method === "chat.runTranscript")).toBe(false);
  });

  test("a host out of reach is not dialed to read a run", async () => {
    const claude = runSetup(
      { program: "claude", running: true, sessionId: "sess-0001", home: "/c" },
      false,
    );
    expect((await claude.host.printRunTranscript(WS, TAB, RUN, undefined)).found).toBe(false);
    expect(claude.dialed()).toBe(0);
    expect(claude.channel.calls).toEqual([]);

    const codex = await openSetup();
    const id = await codex.reader();
    const before = codex.dialed();
    codex.drop();
    codex.channel.calls.length = 0;
    expect(await codex.host.startPrintRunReader(WS, TAB, RUN)).toEqual({
      ok: false,
      reason: "none",
    });
    await expect(codex.host.send(WS, id, { id: 1, method: "thread/read" })).rejects.toThrow();
    await codex.host.call("close", { workspaceId: WS, tabId: id });
    await expect(codex.host.send(WS, id, { id: 1, method: "thread/read" })).rejects.toMatchObject({
      code: "chat.reader-read-only",
    });
    expect(codex.channel.calls).toEqual([]);
    expect(codex.dialed()).toBe(before);
  });

  test("a codex exec run's reader starts with the run's CODEX_HOME", async () => {
    const { host, channel } = await openSetup();
    const started = await host.startPrintRunReader(WS, TAB, RUN);
    if (!started.ok) throw new Error(`not started: ${started.reason}`);
    expect(Object.keys(started).sort()).toEqual(["ok", "readerTabId"]);
    const start = channel.calls.find((call) => call.method === "chat.start")?.params as {
      tabId: string;
      cwd: string;
      args: string[];
      env: Record<string, string>;
    };
    expect(start.tabId).toBe(started.readerTabId);
    expect(start.tabId).not.toBe(TAB);
    expect(start.cwd).toBe("/repo");
    expect(start.args).toEqual(["app-server"]);
    expect(start.env.CODEX_HOME).toBe("/home/u/.codex-work");
  });

  test("a reader's tab id passes the IPC contract of chat.send and chat.close", async () => {
    const { reader } = await openSetup();
    const id = await reader();
    const call = ipcContract.chat.call;
    expect(
      call.send.args.safeParse({
        workspaceId: WS,
        tabId: id,
        message: { id: 1, method: "thread/read" },
      }).success,
    ).toBe(true);
    expect(call.close.args.safeParse({ workspaceId: WS, tabId: id }).success).toBe(true);
    expect(call.stop.args.safeParse({ workspaceId: WS, tabId: id }).success).toBe(false);
    for (const tabId of ["print-run-reader-made-up", `${id}0`, `x${id}`, id.toUpperCase()]) {
      expect(call.close.args.safeParse({ workspaceId: WS, tabId }).success).toBe(false);
    }
  });

  test("a reader is told only reads of its own run's thread", async () => {
    const { host, channel, reader } = await openSetup();
    const id = await reader();
    channel.calls.length = 0;
    const sent = () =>
      channel.calls
        .filter((call) => call.method === "chat.send")
        .map((call) => (call.params as { message: unknown }).message);

    await host.send(WS, id, { id: 1, method: "thread/read", params: { includeTurns: true } });
    await host.send(WS, id, {
      id: 2,
      method: "thread/turns/list",
      params: { threadId: "th-1", limit: 50 },
      extra: "dropped",
    });
    await host.send(WS, id, { method: "initialized" });
    expect(sent()).toEqual([
      { id: 1, method: "thread/read", params: { includeTurns: true, threadId: "th-1" } },
      { id: 2, method: "thread/turns/list", params: { threadId: "th-1", limit: 50 } },
      { method: "initialized" },
    ]);

    const refused = { code: "chat.reader-read-only" };
    for (const message of [
      { id: 3, method: "thread/read", params: { threadId: "th-other" } },
      { id: 4, method: ["thread/read"], params: {} },
      { id: 5, method: "turn/start", params: {} },
      { id: 6, method: "thread/resume", params: { threadId: "th-1" } },
      { id: 7, result: { decision: "accept" } },
      { id: 8, method: "thread/read", params: ["th-other"] },
      { id: { a: 1 }, method: "thread/read" },
    ]) {
      await expect(
        host.send(WS, id, message as unknown as Record<string, unknown>),
      ).rejects.toMatchObject(refused);
    }
    await expect(
      host.send(WS, "print-run-reader-made-up", { id: 9, method: "thread/read" }),
    ).rejects.toMatchObject(refused);
    expect(sent()).toHaveLength(3);
  });

  test("no reader starts for a claude run, another tab's, or a tab that closed", async () => {
    const claude = await openSetup({
      program: "claude",
      running: false,
      sessionId: "s",
      home: "/c",
    });
    expect(await claude.host.startPrintRunReader(WS, TAB, RUN)).toEqual({
      ok: false,
      reason: "none",
    });
    expect(await claude.host.startPrintRunReader(WS, TAB, "run-9")).toEqual({
      ok: false,
      reason: "none",
    });

    const unopened = runSetup(CODEX_RUN);
    expect(await unopened.host.startPrintRunReader(WS, TAB, RUN)).toEqual({
      ok: false,
      reason: "none",
    });
    const closed = await openSetup();
    await closed.host.call("close", { workspaceId: WS, tabId: TAB });
    closed.channel.calls.length = 0;
    expect(await closed.host.startPrintRunReader(WS, TAB, RUN)).toEqual({
      ok: false,
      reason: "none",
    });
    for (const made of [claude, unopened, closed]) {
      expect(made.channel.calls.some((call) => call.method === "chat.start")).toBe(false);
    }
  });

  test("a tab's runs have two readers up at most, and one that closed is not counted", async () => {
    const { host, reader, closes } = await openSetup();
    const a = await reader();
    const b = await reader();
    await host.call("close", { workspaceId: WS, tabId: b });
    expect(closes()).toEqual([b]);
    const c = await reader();
    await flushed();
    expect(closes()).toEqual([b]);
    const d = await reader();
    await flushed();
    expect(closes()).toEqual([b, a]);
    await host.send(WS, c, { id: 1, method: "thread/read" });
    await host.send(WS, d, { id: 1, method: "thread/read" });
    await expect(host.send(WS, a, { id: 1, method: "thread/read" })).rejects.toMatchObject({
      code: "chat.reader-read-only",
    });
  });

  test("a reader whose program ended is up no longer", async () => {
    const { host, channel, reader, closes } = await openSetup();
    const a = await reader();
    const b = await reader();
    channel.emit("chat.exit", { workspaceId: WS, tabId: a });
    await expect(host.send(WS, a, { id: 1, method: "thread/read" })).rejects.toMatchObject({
      code: "chat.reader-read-only",
    });
    await reader();
    await flushed();
    expect(closes()).toEqual([]);
    await host.send(WS, b, { id: 1, method: "thread/read" });
  });

  test("readers end with their tab, the window, and the app", async () => {
    const tab = await openSetup();
    const a = await tab.reader();
    const b = await tab.reader();
    await tab.host.call("close", { workspaceId: WS, tabId: TAB });
    await flushed();
    expect(tab.closes().sort()).toEqual([TAB, a, b].sort());

    const win = await openSetup();
    const [mine, others] = [7, 8];
    const start = async (opener: number) => {
      const started = await win.host.startPrintRunReader(WS, TAB, RUN, opener);
      if (!started.ok) throw new Error(`not started: ${started.reason}`);
      return started.readerTabId;
    };
    const c = await start(mine);
    const kept = await start(others);
    win.host.closePrintRunReadersOf(mine);
    await flushed();
    expect(win.closes()).toEqual([c]);
    await expect(win.host.send(WS, c, { id: 1, method: "thread/read" })).rejects.toMatchObject({
      code: "chat.reader-read-only",
    });
    await win.host.send(WS, kept, { id: 1, method: "thread/read" });

    const app = await openSetup();
    const d = await app.reader();
    app.host.dispose();
    await flushed();
    expect(app.closes()).toEqual([d]);
    expect(await app.host.startPrintRunReader(WS, TAB, RUN)).toEqual({ ok: false, reason: "none" });
  });

  test("readers an agent still has from an app that ended are closed as it connects", async () => {
    const made = runSetup(CODEX_RUN);
    made.channel.listed = [
      { workspaceId: WS, tabId: TAB },
      { workspaceId: WS, tabId: "print-run-reader-left-behind" },
    ];
    await made.host.start(WS, TAB, "/repo", {});
    await flushed();
    expect(made.closes()).toEqual(["print-run-reader-left-behind"]);
  });
});

describe("attachRoot", () => {
  const asked = (channel: FakeChannel) =>
    channel.calls.filter((call) => call.method === "chat.attachRoot").length;

  test("is what the workspace's agent answers, asked once a connection", async () => {
    let channel = new FakeChannel();
    const { host } = setup({ peekAgentChannel: async () => channel });
    channel.attachRootAnswer = { root: "C:\\Users\\k\\.nexus-code\\attach" };
    expect(await host.attachRoot(WS)).toBe("C:\\Users\\k\\.nexus-code\\attach");
    expect(await host.attachRoot(WS)).toBe("C:\\Users\\k\\.nexus-code\\attach");
    expect(asked(channel)).toBe(1);
    channel = new FakeChannel();
    channel.attachRootAnswer = { root: "/home/k/elsewhere/attach" };
    expect(await host.attachRoot(WS)).toBe("/home/k/elsewhere/attach");
    expect(asked(channel)).toBe(1);
  });

  test("is null from an agent too old to tell, asked no more on that connection", async () => {
    const channel = new FakeChannel();
    channel.attachRootError = "unsupported-method";
    const { host } = setup({ peekAgentChannel: async () => channel });
    expect(await host.attachRoot(WS)).toBeNull();
    expect(await host.attachRoot(WS)).toBeNull();
    expect(asked(channel)).toBe(1);
  });

  test("is null on a network share, asked no more on that connection", async () => {
    const channel = new FakeChannel();
    channel.attachRootAnswer = { root: "\\\\server\\share\\Users\\k\\.nexus-code\\attach" };
    const { host } = setup({ peekAgentChannel: async () => channel });
    expect(await host.attachRoot(WS)).toBeNull();
    expect(await host.attachRoot(WS)).toBeNull();
    expect(asked(channel)).toBe(1);
  });

  test("is null when asking fails, and asked again the next time", async () => {
    const channel = new FakeChannel();
    channel.attachRootError = "transport.timeout";
    const { host } = setup({ peekAgentChannel: async () => channel });
    expect(await host.attachRoot(WS)).toBeNull();
    channel.attachRootError = undefined;
    channel.attachRootAnswer = { root: "/home/k/.nexus-code/attach" };
    expect(await host.attachRoot(WS)).toBe("/home/k/.nexus-code/attach");
    expect(asked(channel)).toBe(2);
  });

  test("is null with no agent up, or no answer in it, and dials no host", async () => {
    const channel = new FakeChannel();
    const dialed: string[] = [];
    const { host } = setup({
      peekAgentChannel: async () => null,
      getAgentChannel: async (id) => {
        dialed.push(id);
        return channel;
      },
    });
    expect(await host.attachRoot(WS)).toBeNull();
    expect(dialed).toEqual([]);
    const answered = setup({ peekAgentChannel: async () => channel });
    expect(await answered.host.attachRoot(WS)).toBeNull();
    expect(await setup().host.attachRoot(WS)).toBeNull();
  });
});

describe("peekTail", () => {
  const profiles: AgentProfile[] = [
    { id: "work", agent: "claude", dir: "/profiles/work", name: "Work", color: "" },
    { id: "side", agent: "codex", dir: "/profiles/side", name: "Side", color: "" },
  ];
  const profile = (id: string) => profiles.find((p) => p.id === id) ?? null;
  const peeking = (channel: FakeChannel | null) => {
    const dialed: string[] = [];
    const { host } = setup(
      {
        peekAgentChannel: async () => channel,
        getAgentChannel: async (id) => {
          dialed.push(id);
          return new FakeChannel();
        },
        tryGetAgentChannel: async (id) => {
          dialed.push(id);
          return null;
        },
      },
      undefined,
      undefined,
      profile,
    );
    return { host, dialed };
  };

  test("reads a Claude transcript's last page in its profile's folder, starting nothing", async () => {
    const channel = new FakeChannel();
    const { host, dialed } = peeking(channel);
    expect(await host.peekTail(WS, "claude", "session", "work", { turns: 3 })).toEqual({
      offline: false,
      claude: {} as never,
    });
    await host.peekTail(WS, "claude", "session", "work", { cursor: "c1" });
    expect(channel.calls).toEqual([
      {
        method: "chat.transcriptPage",
        params: { sessionId: "session", configDir: "/profiles/work" },
      },
      {
        method: "chat.transcriptPage",
        params: { sessionId: "session", configDir: "/profiles/work", cursor: "c1" },
      },
    ]);
    expect(dialed).toEqual([]);
  });

  test("reads a Codex rollout's end in its profile's folder, with no app-server", async () => {
    const channel = new FakeChannel();
    const { host, dialed } = peeking(channel);
    expect(await host.peekTail(WS, "codex", "thread", "side", { turns: 5 })).toEqual({
      offline: false,
      codex: {} as never,
    });
    expect(channel.calls).toEqual([
      {
        method: "chat.rolloutTail",
        params: { threadId: "thread", codexHome: "/profiles/side", turns: 5 },
      },
    ]);
    expect(dialed).toEqual([]);
  });

  test("a workspace whose host is not connected is offline, and is not dialed", async () => {
    const { host, dialed } = peeking(null);
    expect(await host.peekTail(WS, "claude", "session", undefined)).toEqual({ offline: true });
    expect(await host.peekTail(WS, "codex", "thread", undefined)).toEqual({ offline: true });
    expect(dialed).toEqual([]);
    expect(await setup().host.peekTail(WS, "codex", "thread", undefined)).toEqual({
      offline: true,
    });
  });

  test("an agent too old to read it gives neither history; another failure is told", async () => {
    const channel = new FakeChannel();
    const { host } = peeking(channel);
    channel.transcriptPageError = "unsupported-method";
    expect(await host.peekTail(WS, "claude", "session", undefined)).toEqual({ offline: false });
    expect(channel.calls.map((call) => call.method)).toEqual(["chat.transcriptPage"]);
    channel.transcriptPageError = "transport.timeout";
    await expect(host.peekTail(WS, "claude", "session", undefined)).rejects.toMatchObject({
      code: "transport.timeout",
    });
  });
});

describe("Claude instruction history", () => {
  const parent = "11111111-aaaa-4aaa-8aaa-111111111111";
  const child = "22222222-bbbb-4bbb-8bbb-222222222222";
  const childTab = "33333333-cccc-4ccc-8ccc-333333333333";

  function instructionsFixture() {
    const digests = new Map<string, string | null>();
    const open = () =>
      setup({}, undefined, undefined, undefined, {
        instructions: (_workspaceId, _profile, session) => session ?? "",
        claudeInstructionDigests: {
          get: (workspaceId, sessionId) => digests.get(`${workspaceId}:${sessionId}`),
          save: (workspaceId, sessionId, digest) => {
            digests.set(`${workspaceId}:${sessionId}`, digest);
          },
        },
      });

    async function sendOriginalReplacement(...later: string[]) {
      const { host, channel } = open();
      await host.start(WS, TAB, "/repo", {}, undefined, "BASE");
      const launch = launchOf(channel);
      expect(
        host.claudeHookInstructions(WS, TAB, launch, { sessionId: parent, phase: "start" }),
      ).toBe("");
      for (const instructions of ["ECHO", ...later]) {
        await host.send(WS, TAB, { type: "user" }, { instructions });
        expect(
          host.claudeHookInstructions(WS, TAB, launch, { sessionId: parent, phase: "prompt" }),
        ).toEndWith(instructions);
      }
      await host.call("close", { workspaceId: WS, tabId: TAB });
    }

    return { open, digests, sendOriginalReplacement };
  }

  function launchOf(channel: FakeChannel): string {
    const params = channel.calls.findLast(({ method }) => method === "chat.start")?.params as {
      env: Record<string, string>;
    };
    return params.env.NEXUS_CHAT_INSTRUCTION_LAUNCH ?? "";
  }

  test.each([
    "prompt",
    "restore",
  ] as const)("a %s hook picks up saved session edits and clears without another send", async (phase) => {
    let saved = { profileId: "claude-default", instructions: "BASE" };
    const instructions = mock(
      (_workspaceId: string, _profile: AgentProfile, session?: string) => session ?? "",
    );
    const { host, channel } = setup({}, undefined, undefined, undefined, {
      instructions,
      savedClaudeInstructions: () => saved,
    });
    await host.start(WS, TAB, "/repo", {}, undefined, saved.instructions);
    await host.send(WS, TAB, { type: "user" }, { instructions: saved.instructions });
    const launch = launchOf(channel);
    const hook = { sessionId: parent, phase };

    saved = { profileId: "other-profile", instructions: "EDITED" };
    expect(host.claudeHookInstructions(WS, TAB, launch, hook)).toEndWith("EDITED");
    expect(instructions).toHaveBeenLastCalledWith(
      WS,
      expect.objectContaining({ id: "claude-default" }),
      "EDITED",
    );

    saved = { ...saved, instructions: "" };
    expect(host.claudeHookInstructions(WS, TAB, launch, hook)).toContain(
      "NexusCode instructions were cleared.",
    );
  });

  test("a restarted app replaces a stale block on the first prompt of a resumed chat", async () => {
    const { open, sendOriginalReplacement } = instructionsFixture();
    await sendOriginalReplacement();
    const { host, channel } = open();
    await host.start(WS, TAB, "/repo", { resume: parent }, undefined, "KILO");
    const launch = launchOf(channel);

    expect(
      host.claudeHookInstructions(WS, TAB, launch, { sessionId: parent, phase: "start" }),
    ).toBe("");
    expect(
      host.claudeHookInstructions(WS, TAB, launch, { sessionId: parent, phase: "prompt" }),
    ).toEndWith("KILO");
    expect(
      host.claudeHookInstructions(WS, TAB, launch, { sessionId: parent, phase: "prompt" }),
    ).toBe("");
    expect(
      host.claudeHookInstructions(WS, TAB, launch, { sessionId: parent, phase: "restore" }),
    ).toBe("");
  });

  test("a fork replaces its inherited block on the first prompt without changing the source", async () => {
    const { open, digests, sendOriginalReplacement } = instructionsFixture();
    await sendOriginalReplacement();
    const original = digests.get(`${WS}:${parent}`);
    const { host, channel } = open();
    await host.start(
      WS,
      childTab,
      "/repo",
      { resume: `/profile/${parent}.jsonl`, fork: true },
      undefined,
      "KILO",
    );
    const launch = launchOf(channel);

    expect(
      host.claudeHookInstructions(WS, childTab, launch, { sessionId: child, phase: "start" }),
    ).toBe("");
    expect(digests.get(`${WS}:${child}`)).toBe(original);
    expect(
      host.claudeHookInstructions(WS, childTab, launch, { sessionId: child, phase: "prompt" }),
    ).toEndWith("KILO");
    expect(
      host.claudeHookInstructions(WS, childTab, launch, { sessionId: child, phase: "prompt" }),
    ).toBe("");
    expect(digests.get(`${WS}:${parent}`)).toBe(original);
    expect(digests.get(`${WS}:${child}`)).toBe(claudeInstructionLaunchState(launch)?.systemDigest);
  });

  test("a fork keeps a matching inherited block without repeating it and passes it to later resumes", async () => {
    const { open, digests, sendOriginalReplacement } = instructionsFixture();
    await sendOriginalReplacement();
    const { host, channel } = open();
    await host.start(WS, childTab, "/repo", { resume: parent, fork: true }, undefined, "ECHO");
    const launch = launchOf(channel);
    host.claudeHookInstructions(WS, childTab, launch, { sessionId: child, phase: "start" });
    expect(
      host.claudeHookInstructions(WS, childTab, launch, { sessionId: child, phase: "prompt" }),
    ).toBe("");
    expect(digests.get(`${WS}:${child}`)).toBe(digests.get(`${WS}:${parent}`));

    const resumed = open();
    await resumed.host.start(WS, childTab, "/repo", { resume: child }, undefined, "KILO");
    expect(
      resumed.host.claudeHookInstructions(WS, childTab, launchOf(resumed.channel), {
        sessionId: child,
        phase: "prompt",
      }),
    ).toEndWith("KILO");
  });

  test("a fork from an earlier message refreshes instructions once even when the source matches", async () => {
    const { open, digests, sendOriginalReplacement } = instructionsFixture();
    await sendOriginalReplacement("KILO");
    const source = digests.get(`${WS}:${parent}`);
    const { host, channel } = open();
    await host.start(
      WS,
      childTab,
      "/repo",
      { resume: parent, fork: true, resumeAt: "earlier-message" },
      undefined,
      "KILO",
    );
    const launch = launchOf(channel);

    expect(source).toBe(claudeInstructionLaunchState(launch)?.systemDigest);
    expect(
      host.claudeHookInstructions(WS, childTab, launch, { sessionId: child, phase: "start" }),
    ).toBe("");
    expect(
      host.claudeHookInstructions(WS, childTab, launch, { sessionId: child, phase: "prompt" }),
    ).toEndWith("KILO");
    expect(
      host.claudeHookInstructions(WS, childTab, launch, { sessionId: child, phase: "prompt" }),
    ).toBe("");
    expect(digests.get(`${WS}:${parent}`)).toBe(source);
    expect(digests.get(`${WS}:${child}`)).toBe(source);
  });

  test.each([
    false,
    true,
  ])("resuming skips a replacement when the history had a matching block: %s", async (hadBlock) => {
    const { open, digests, sendOriginalReplacement } = instructionsFixture();
    if (hadBlock) await sendOriginalReplacement();
    const { host, channel } = open();
    await host.start(WS, TAB, "/repo", { resume: parent }, undefined, "ECHO");
    const launch = launchOf(channel);

    expect(
      host.claudeHookInstructions(WS, TAB, launch, { sessionId: parent, phase: "start" }),
    ).toBe("");
    expect(
      host.claudeHookInstructions(WS, TAB, launch, { sessionId: parent, phase: "prompt" }),
    ).toBe("");
    expect(digests.has(`${WS}:${parent}`)).toBe(hadBlock);
  });
});

describe("chat launch", () => {
  test("the Claude usage probe starts the profile directly without session hooks or persistence", async () => {
    const { host, channel } = setup({}, undefined, undefined, (id) => ({
      agent: "claude",
      id,
      name: "",
      color: "",
      dir: "",
      env: { PROFILE_MARKER: "account" },
    }));
    try {
      expect(await host.start(WS, TAB, "/repo", { usageOnly: true })).toMatchObject({ ok: true });
      const call = channel.calls.find(({ method }) => method === "chat.start");
      expect(call?.params).toMatchObject({
        program: channel.found.path,
        args: [
          ...CLAUDE_TAB_ARGS,
          "--no-session-persistence",
          "--strict-mcp-config",
          "--settings",
          '{"disableAllHooks":true}',
        ],
        env: { PROFILE_MARKER: "account" },
      });
    } finally {
      await host.call("close", { workspaceId: WS, tabId: TAB });
    }
  });

  test("Claude launches and Codex turns in a task use the parent workspace layer", async () => {
    const defaults = { pinned: false, tabs: [] };
    const parent = WorkspaceMetaSchema.parse({
      ...defaults,
      id: "aaaaaaaa-aaaa-4aaa-8aaa-bbbbbbbbbbbb",
      name: "Parent",
      rootPath: "/repo",
    });
    const task = WorkspaceMetaSchema.parse({
      ...defaults,
      id: WS,
      name: "Task",
      rootPath: "/worktree",
      task: { parentId: parent.id, branch: "task", worktreePath: "/worktree" },
    });
    const config = { workspaces: { [parent.id]: "Parent rules", [task.id]: "Legacy rules" } };
    const { host, channel } = setup({}, undefined, undefined, undefined, {
      instructions: (workspaceId, profile, session) =>
        instructionsFor(config, profile, workspaceId, [parent, task], session),
    });
    const layers = "## Workspace: Parent\nParent rules\n\n## This session\nSession rules";

    await host.start(WS, TAB, "/worktree", {}, undefined, "Session rules");
    const { args } = channel.calls.find(({ method }) => method === "chat.start")?.params as {
      args: string[];
    };
    const prompt = args[args.indexOf("--append-system-prompt") + 1];
    expect(prompt).toEndWith(layers);
    expect(prompt).not.toContain("Legacy rules");

    await host.send(WS, TAB, { method: "turn/start" }, { instructions: "Session rules" });
    const { codexContext } = channel.calls.at(-1)?.params as {
      codexContext: { instructions: string };
    };
    expect(codexContext.instructions).toEndWith(layers);
    expect(codexContext.instructions).not.toContain("Legacy rules");
  });

  test("resume and fork add their flags after the stream-json ones", () => {
    expect(claudeTabArgs({})).toEqual([
      ...CLAUDE_TAB_ARGS,
      "--append-system-prompt",
      CLAUDE_TAB_PROMPT,
    ]);
    expect(claudeTabArgs({ resume: "s1" }).slice(-2)).toEqual(["--resume", "s1"]);
    expect(claudeTabArgs({ resume: "s1", fork: true, resumeAt: "u9" }).slice(-5)).toEqual([
      "--resume",
      "s1",
      "--fork-session",
      "--resume-session-at",
      "u9",
    ]);
    expect(claudeTabArgs({ resume: "s1", resumeAt: "u9" })).not.toContain("--resume-session-at");
    expect(claudeTabArgs({}, "C:\\h.json").slice(0, 2)).toEqual(["--settings", "C:\\h.json"]);
  });

  test("adds the merged instructions to the existing system prompt argument", () => {
    const instructions = "# Instructions set in NexusCode\n\n## This session\nUse Korean.";
    const args = claudeTabArgs({ resume: "s1" }, undefined, null, instructions);
    expect(args[args.indexOf("--append-system-prompt") + 1]).toBe(
      `${CLAUDE_TAB_PROMPT}\n\n${instructions}`,
    );
    expect(args.filter((arg) => arg === "--append-system-prompt")).toHaveLength(1);
  });

  test("a prompt file replaces the prompt argument and carries no text on the line", () => {
    const args = claudeTabArgs({ resume: "s1" }, undefined, null, "x", "C:\runp.txt");
    expect(args).not.toContain("--append-system-prompt");
    expect(args[args.indexOf("--append-system-prompt-file") + 1]).toBe("C:\runp.txt");
    expect(args.join(" ")).not.toContain(CLAUDE_TAB_PROMPT);
  });

  test("only a claude known to take --append-system-prompt-file is given a file", () => {
    expect(takesAppendPromptFile(APPEND_PROMPT_FILE_FROM)).toBe(true);
    expect(takesAppendPromptFile("2.1.321")).toBe(true);
    for (const version of ["2.1.68", null, "garbage"]) {
      expect(takesAppendPromptFile(version)).toBe(false);
    }
  });

  test("Windows argument escaping matches Go's os/exec", () => {
    expect(escapeWindowsArg("")).toBe('""');
    expect(escapeWindowsArg("plain")).toBe("plain");
    expect(escapeWindowsArg('a"b')).toBe('a\\"b');
    expect(escapeWindowsArg('a\\"b')).toBe('a\\\\\\"b');
    expect(escapeWindowsArg("a\b")).toBe("a\b");
    expect(escapeWindowsArg("a b")).toBe('"a b"');
    expect(escapeWindowsArg("a b\\")).toBe('"a b\\\\"');
  });

  test("the command line length counts the escapes, and quotes can exceed the limit", () => {
    expect(windowsCommandLineLength("c.exe", ["-p", "a b"])).toBe('c.exe -p "a b"'.length);
    const quotes = '"'.repeat(WINDOWS_COMMAND_LINE_MAX / 2);
    expect(windowsCommandLineTooLong("c.exe", ["--append-system-prompt", quotes])).toBe(true);
    expect(windowsCommandLineTooLong("c.exe", ["--append-system-prompt", "a".repeat(30_000)])).toBe(
      false,
    );
  });

  test("a claude that takes it is asked for its thinking's summaries, before a resume", () => {
    const flag = ["--thinking-display", "summarized"];
    const args = claudeTabArgs({ resume: "s1" }, undefined, "2.1.323");
    expect(args.slice(-4)).toEqual([...flag, "--resume", "s1"]);
    expect(claudeTabArgs({}, undefined, THINKING_DISPLAY_FROM).slice(-2)).toEqual(flag);
    for (const version of ["2.1.0", null, "garbage"]) {
      expect(claudeTabArgs({}, undefined, version)).not.toContain("--thinking-display");
    }
    expect(takesThinkingDisplay(THINKING_DISPLAY_FROM)).toBe(true);
    expect(takesThinkingDisplay("3.0.0")).toBe(true);
  });

  test("the env marks the tab for the wrapper and turns on file checkpoints", () => {
    const env = claudeTabEnv({
      workspaceId: WS,
      tabId: TAB,
      path: "/a:/b",
      wrapperBinDir: "/w",
      agentBin: "/w/agent",
      agentSocket: "/s",
      hookToken: "t",
    });
    expect(env).toMatchObject({
      NEXUS_IN_APP: "1",
      NEXUS_WRAPPER_SELF_DIR: "/w",
      NEXUS_TAB_ID: TAB,
      NEXUS_AGENT_BIN: "/w/agent",
      NEXUS_AGENT_PRINT_RUN: "1",
      NEXUS_AGENT_EXEC_RUN: "1",
      NEXUS_AGENT_SOCKET: "/s",
      NEXUS_HOOK_TOKEN: "t",
      PATH: "/a:/b",
      CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: "true",
    });
    expect(env.TERM_PROGRAM).toBeUndefined();
    expect(env.NEXUS_CLAUDE_TAB_ID).toBeUndefined();

    const windows = claudeTabEnv({
      workspaceId: WS,
      tabId: TAB,
      wrapperBinDir: null,
      agentBin: null,
      withoutWrapper: true,
    });
    expect(windows.NEXUS_CLAUDE_TAB_ID).toBe(TAB);
    expect(windows.NEXUS_CLAUDE_PRINT).toBe("1");
    expect(windows.BASH_ENV).toBeUndefined();

    const gitBash = claudeTabEnv({
      workspaceId: WS,
      tabId: TAB,
      wrapperBinDir: null,
      agentBin: null,
      withoutWrapper: true,
      gitBash: {
        wrapperDir: "C:\\Users\\u\\.nexus-code\\bin",
        bashEnv: "C:\\Users\\u\\.nexus-code\\shim\\ws\\bashenv",
      },
    });
    expect(gitBash.BASH_ENV).toBe("/c/Users/u/.nexus-code/shim/ws/bashenv");
    expect(gitBash.NEXUS_BASH_WRAPPER_DIR).toBe("/c/Users/u/.nexus-code/bin");
    expect(gitBash.PATH).toBeUndefined();
  });

  test("a Windows path as Git Bash names it", () => {
    expect(gitBashPath("C:\\Users\\u\\.nexus-code\\bin")).toBe("/c/Users/u/.nexus-code/bin");
    expect(gitBashPath("d:\\x")).toBe("/d/x");
    expect(gitBashPath("\\\\server\\share\\x")).toBe("//server/share/x");
    expect(gitBashPath("/already/posix")).toBe("/already/posix");
  });

  test("a Codex tab's env marks its commands as inside the tab's own session", () => {
    const context = {
      workspaceId: WS,
      tabId: TAB,
      path: "/a:/b",
      wrapperBinDir: "/w",
      agentBin: "/w/agent",
      agentSocket: "/s",
      hookToken: "t",
      shimDir: "/shim",
    };
    expect(codexTabEnv(context)).toEqual({
      NEXUS_IN_APP: "1",
      NEXUS_WRAPPER_SELF_DIR: "/w",
      NEXUS_WORKSPACE_ID: WS,
      NEXUS_TAB_ID: TAB,
      NEXUS_CLAUDE_TAB_ID: TAB,
      NEXUS_AGENT_BIN: "/w/agent",
      NEXUS_AGENT_PRINT_RUN: "1",
      NEXUS_AGENT_EXEC_RUN: "1",
      NEXUS_AGENT_SOCKET: "/s",
      NEXUS_HOOK_TOKEN: "t",
      PATH: "/a:/b",
      ZDOTDIR: "/shim",
      NEXUS_USER_ZDOTDIR: "",
      BASH_ENV: "/shim/bashenv",
    });
    const unshimmed = codexTabEnv({ ...context, shimDir: null });
    expect(unshimmed.NEXUS_CLAUDE_TAB_ID).toBe(TAB);
    expect(unshimmed.ZDOTDIR).toBeUndefined();
    expect(unshimmed.BASH_ENV).toBeUndefined();
    expect(
      codexTabEnv({
        workspaceId: WS,
        tabId: TAB,
        wrapperBinDir: null,
        agentBin: null,
        shimDir: "/shim",
      }),
    ).toEqual({ NEXUS_CLAUDE_TAB_ID: TAB });
  });

  test("parses claude --version", () => {
    expect(parseClaudeVersion("2.1.318 (Claude Code)\n")).toBe("2.1.318");
    expect(parseClaudeVersion("Node 22.14.0 was found\r\n  codex-cli 0.166.0\r\n")).toBe("0.166.0");
    expect(parseClaudeVersion("diagnostic: settings schema 2.1.318")).toBeNull();
    expect(parseClaudeVersion("nope")).toBeNull();
  });

  test("background sessions: list, send with the prompt after --, stop", () => {
    expect(claudeCommandArgs({ kind: "agents" }, "/repo")).toEqual([
      "agents",
      "--json",
      "--all",
      "--cwd",
      "/repo",
    ]);
    expect(
      claudeCommandArgs(
        { kind: "background", sessionId: "s1", model: "haiku", prompt: "-v go on" },
        "/r",
      ),
    ).toEqual(["--bg", "--resume", "s1", "--model", "haiku", "--", "-v go on"]);
    expect(claudeCommandArgs({ kind: "background", prompt: "" }, "/r")).toEqual(["--bg"]);
    expect(claudeCommandArgs({ kind: "stop", id: "8c55b250" }, "/r")).toEqual(["stop", "8c55b250"]);
  });

  test("/config's list: no session, hooks or MCP servers, then the bare command", () => {
    const args = claudeCommandArgs({ kind: "configUsage" }, "/r");
    expect(args).toContain("--no-session-persistence");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--mcp-config");
    expect(args.slice(-1)).toEqual(["/config"]);
  });

  test("plugins: the list, and each change as JSON in its scope", () => {
    expect(claudeCommandArgs({ kind: "plugins" }, "/r")).toEqual(["plugin", "list", "--json"]);
    expect(
      claudeCommandArgs(
        { kind: "plugin", action: "disable", plugin: "a@m", scope: "project" },
        "/r",
      ),
    ).toEqual(["plugin", "disable", "a@m", "--json", "--scope", "project"]);
    expect(claudeCommandArgs({ kind: "plugin", action: "uninstall", plugin: "a@m" }, "/r")).toEqual(
      ["plugin", "uninstall", "a@m", "--json", "--keep-data"],
    );
  });
});

describe("ChatHost", () => {
  test("an omitted default profile has the same environment in chat and the terminal", async () => {
    const profile: AgentProfile = {
      id: "claude-default",
      agent: "claude",
      name: "",
      color: "blue",
      dir: "",
      env: {
        CLAUDE_CONFIG_DIR: "/profiles/default",
        CUSTOM: "configured",
        nexus_hook_token: "stale",
        NEXUS_AGENT_SOCKET: "/stale.sock",
        NEXUS_OTHER: "stale",
      },
    };
    const { host, channel } = setup({}, undefined, undefined, (id) =>
      id === profile.id ? profile : null,
    );
    await host.start(WS, TAB, "/repo", {});
    const terminal = await host.terminalProfileEnv(WS, undefined);
    expect(terminal).toEqual(await host.terminalProfileEnv(WS, profile.id));
    expect(terminal).toEqual({ CLAUDE_CONFIG_DIR: "/profiles/default", CUSTOM: "configured" });
    const start = channel.calls.find(({ method }) => method === "chat.start")?.params;
    expect(start).toMatchObject({
      env: { ...terminal, NEXUS_AGENT_SOCKET: "/tmp/h.sock", NEXUS_HOOK_TOKEN: "tok" },
    });
    expect((start as { env: Record<string, string> }).env).not.toHaveProperty("NEXUS_OTHER");
    await host.transcript(WS, "session");
    await host.transcriptPage(WS, "session", undefined, {});
    await host.deleteSession(WS, "/repo", "session");
    expect(
      channel.calls.filter(
        ({ method }) =>
          method === "chat.transcript" ||
          method === "chat.transcriptPage" ||
          method === "chat.deleteSession",
      ),
    ).toEqual([
      {
        method: "chat.transcript",
        params: { sessionId: "session", configDir: "/profiles/default" },
      },
      {
        method: "chat.transcriptPage",
        params: { sessionId: "session", configDir: "/profiles/default" },
      },
      {
        method: "chat.deleteSession",
        params: { sessionId: "session", cwd: "/repo", configDir: "/profiles/default" },
      },
    ]);
  });

  test("passes a custom Claude profile to the wrapper and terminal on the workspace host", async () => {
    const connection: CustomConnection = {
      method: "custom",
      baseUrl: "http://127.0.0.1:8080",
      auth: "bearer",
      defaultModel: "custom-model",
      models: [{ id: "custom-model", label: "Custom" }],
      advanced: { headers: { "X-Secret": "claude-header-value" } },
    };
    const profile: AgentProfile = {
      id: "claude-default",
      agent: "claude",
      name: "",
      color: "blue",
      dir: "",
      connection,
      env: { ANTHROPIC_AUTH_TOKEN: "older key" },
    };
    const { host, channel } = setup(
      {},
      undefined,
      undefined,
      (id) => (id === profile.id ? profile : null),
      { connectionKey: async () => "sealed-key" },
    );
    expect(await host.start(WS, TAB, "/repo", {})).toMatchObject({ ok: true });
    expect(await host.terminalProfileEnv(WS, profile.id)).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: "sealed-key",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8080",
    });
    const launch = channel.calls.find(({ method }) => method === "chat.start")?.params;
    expect(launch).toMatchObject({
      args: expect.arrayContaining(["--model=custom-model"]),
      env: {
        ANTHROPIC_AUTH_TOKEN: "sealed-key",
        NEXUS_CLAUDE_MODEL_PICKER:
          '{"replaceBuiltInOptions":true,"options":[{"model":"custom-model","label":"Custom"}]}',
        ANTHROPIC_CUSTOM_HEADERS: "X-Secret: claude-header-value",
      },
    });
    expect(JSON.stringify(launch?.args)).not.toContain("claude-header-value");
    expect(JSON.stringify(launch?.args)).not.toContain("sealed-key");
  });

  test("puts Codex's catalog on the workspace agent before launching Codex", async () => {
    const profile: AgentProfile = {
      id: "codex-default",
      agent: "codex",
      name: "",
      color: "cyan",
      dir: "",
      connection: {
        method: "custom",
        baseUrl: "http://127.0.0.1:8080/v1",
        defaultModel: "custom-model",
        models: [{ id: "custom-model" }],
        advanced: { headers: { "X-Secret": "codex-header-value" } },
      },
    };
    const { host, channel } = setup(
      {},
      undefined,
      undefined,
      (id) => (id === profile.id ? profile : null),
      { connectionKey: async () => "sealed-key" },
    );
    channel.found = { path: "/remote/bin/codex" };
    expect(await host.startCodex(WS, TAB, "/repo", {})).toMatchObject({ ok: true });
    const calls = channel.calls.filter(({ method }) =>
      ["chat.writeCodexCatalog", "chat.start"].includes(method),
    );
    expect(calls).toMatchObject([
      {
        method: "chat.writeCodexCatalog",
        params: { catalog: { models: [{ slug: "custom-model" }] } },
      },
      {
        method: "chat.start",
        params: {
          program: "/remote/bin/codex",
          args: expect.arrayContaining([
            'model_catalog_json="/home/u/.nexus-code/run/codex-catalogs/catalog.json"',
          ]),
          env: {
            NEXUS_PROFILE_CODEX_API_KEY: "sealed-key",
            NEXUS_PROFILE_CODEX_HEADER_0: "codex-header-value",
          },
        },
      },
    ]);
    const args = JSON.stringify(calls[1]?.params.args);
    expect(args).not.toContain("codex-header-value");
    expect(args).not.toContain("sealed-key");
    expect(await host.terminalProfileEnv(WS, profile.id)).toEqual({});
  });

  test("a missing or wrong-agent profile cannot spawn or read, delete, or stage default history", async () => {
    const { host, channel } = setup({}, undefined, undefined);
    for (const id of ["missing", "codex-default"]) {
      expect(await host.start(WS, TAB, "/repo", {}, id)).toMatchObject({
        ok: false,
        reason: "failed",
      });
      await expect(host.transcript(WS, "session", id)).rejects.toThrow(/profile/i);
      await expect(host.transcriptPage(WS, "session", id, {})).rejects.toThrow(/profile/i);
      await expect(host.deleteSession(WS, "/repo", "session", id)).rejects.toThrow(/profile/i);
    }
    await expect(host.stageThread(WS, "thread", { fromProfileId: "missing" })).rejects.toThrow(
      /profile/i,
    );
    expect(
      channel.calls.some(({ method }) =>
        /chat\.(start|transcript|deleteSession|stageThread)/.test(method),
      ),
    ).toBe(false);
  });

  test("a killed chat task ends its background agent in the phone and desktop session lists", async () => {
    const activity = new SessionActivityLog(() => 1234);
    const { host, channel } = setup({}, undefined, (workspaceId, tabId, message) =>
      activity.noteTask(workspaceId, tabId, message),
    );
    await host.start(WS, TAB, "/repo", {});
    const input = { subagent_type: "Explore", run_in_background: true };
    activity.noteHook(WS, TAB, "pre-tool-use", {
      tool_name: "Agent",
      tool_use_id: "toolu_agent",
      tool_input: input,
    });
    activity.noteHook(WS, TAB, "subagent-start", { agent_id: "agent-A", agent_type: "Explore" });
    const current = () => activity.get(WS, TAB)?.agents ?? [];
    expect(sessionAgents(current())?.map((agent) => agent.id)).toEqual(["agent-A"]);
    expect(liveAgents(current())).toHaveLength(1);
    channel.emit("chat.line", {
      workspaceId: WS,
      tabId: TAB,
      dir: "out",
      message: {
        type: "system",
        subtype: "task_started",
        task_type: "local_agent",
        task_id: "task-A",
        tool_use_id: "toolu_agent",
      },
    });
    channel.emit("chat.line", {
      workspaceId: WS,
      tabId: TAB,
      dir: "out",
      replay: true,
      message: {
        type: "system",
        subtype: "task_notification",
        task_id: "task-A",
        status: "killed",
      },
    });
    activity.noteHook(WS, TAB, "post-tool-use", {
      tool_name: "Agent",
      tool_use_id: "toolu_agent",
      tool_input: input,
      tool_response: { status: "async_launched", agentId: "agent-A" },
    });
    expect(current()[0]).toMatchObject({ id: "agent-A", state: "stopped", end: 1234 });
    expect(sessionAgents(current())).toBeUndefined();
    expect(liveAgents(current())).toHaveLength(0);
    host.dispose();
  });

  test("start runs the wrapper with the PATH claude was found on", async () => {
    const { channel, host } = setup();
    const result = await host.start(WS, TAB, "/repo", { resume: "s1" });
    expect(result).toEqual({ ok: true, pid: 42, attached: false, version: "2.1.318" });
    const start = channel.calls.find((c) => c.method === "chat.start")?.params as {
      program: string;
      args: string[];
      env: Record<string, string>;
      cwd: string;
    };
    expect(start.program).toBe("/home/u/.nexus-code/bin/claude");
    expect(start.cwd).toBe("/repo");
    expect(start.args).toContain("--resume");
    expect(start.env.PATH).toBe("/home/u/.local/bin:/usr/bin");
    const probe = channel.calls.find(({ method }) => method === "chat.exec")?.params as {
      program: string;
    };
    expect(start.env.NEXUS_CLAUDE_PROGRAM).toBe(probe.program);
    expect(start.env.NEXUS_HOOK_TOKEN).toBe("tok");
    expect(start).toMatchObject({ resumed: true });
    expect(start).not.toHaveProperty("resetLog");
  });

  test("a rewind's start drops the tab's log first", async () => {
    const { channel, host } = setup();
    await host.start(WS, TAB, "/repo", {
      resume: "s1",
      fork: true,
      resumeAt: "u1",
      resetLog: true,
    });
    const start = channel.calls.find((c) => c.method === "chat.start")?.params as {
      args: string[];
    };
    expect(start).toMatchObject({ resetLog: true, resumed: true });
    expect(start.args).toEqual(
      expect.arrayContaining(["--fork-session", "--resume-session-at", "u1"]),
    );
  });

  test("start without the wrapper runs claude itself", async () => {
    const { channel, host } = setup({ getWrapperBinDir: () => null });
    await host.start(WS, TAB, "/repo", {});
    const start = channel.calls.find((c) => c.method === "chat.start")?.params as {
      program: string;
    };
    expect(start.program).toBe("/home/u/.local/bin/claude");
  });

  describe("start on Windows", () => {
    const SETTINGS = "C:\\Users\\u\\.nexus-code\\claude-settings.json";
    const SERVERLESS = "C:\\Users\\u\\.nexus-code\\claude-settings-serverless.json";
    function windowsStart(
      hookInfo: { socketPath: string; token: string } | null,
      files: { settingsPath?: string; serverlessSettingsPath?: string },
    ) {
      const channel = new FakeChannel();
      channel.found = { path: "C:\\Users\\u\\.local\\bin\\claude.exe" };
      const host = new ChatHost({
        workspaceManager: {
          getAgentChannel: async () => channel,
          tryGetAgentChannel: async () => channel,
          onProviderReady: () => () => {},
          getSpawnHookInfo: async () => hookInfo,
          getWrapperBinDir: () => "C:\\Users\\u\\.nexus-code\\cli",
          getWrapperAgentBin: () => "C:\\Users\\u\\.nexus-code\\bin\\agent.exe",
          getWrapperShimDir: () => "C:\\Users\\u\\.nexus-code\\shim\\ws",
          isLocal: () => true,
        },
        broadcast: () => {},
        windowsAgentFiles: async () => ({ binDir: "C:\\Users\\u\\.nexus-code\\bin", ...files }),
      });
      return { channel, host };
    }
    const startOf = (channel: FakeChannel) =>
      channel.calls.find((c) => c.method === "chat.start")?.params as {
        program: string;
        args: string[];
        env: Record<string, string>;
      };

    test("runs claude itself with every hook, its Bash tool's Git Bash on the wrappers", async () => {
      const { channel, host } = windowsStart(
        { socketPath: "C:\\Users\\u\\.nexus-code\\sockets\\h-1.sock", token: "tok" },
        { settingsPath: SETTINGS, serverlessSettingsPath: SERVERLESS },
      );
      await host.start(WS, TAB, "C:\\repo", {});
      const start = startOf(channel);
      expect(start.program).toBe("C:\\Users\\u\\.local\\bin\\claude.exe");
      expect(start.args.slice(0, 2)).toEqual(["--settings", SETTINGS]);
      expect(start.env).toMatchObject({
        NEXUS_CLAUDE_TAB_ID: TAB,
        NEXUS_AGENT_SOCKET: "C:\\Users\\u\\.nexus-code\\sockets\\h-1.sock",
        BASH_ENV: "/c/Users/u/.nexus-code/shim/ws/bashenv",
        NEXUS_BASH_WRAPPER_DIR: "/c/Users/u/.nexus-code/bin",
      });
    });

    test("without the hook server it keeps only the hooks that run without it", async () => {
      const { channel, host } = windowsStart(null, {
        settingsPath: SETTINGS,
        serverlessSettingsPath: SERVERLESS,
      });
      await host.start(WS, TAB, "C:\\repo", {});
      const start = startOf(channel);
      expect(start.args.slice(0, 2)).toEqual(["--settings", SERVERLESS]);
      expect(start.args).not.toContain(SETTINGS);
      expect(start.env.NEXUS_AGENT_SOCKET).toBeUndefined();
    });

    test("without the hook server or a file for it, it passes no hooks", async () => {
      const { channel, host } = windowsStart(null, { settingsPath: SETTINGS });
      await host.start(WS, TAB, "C:\\repo", {});
      expect(startOf(channel).args).not.toContain("--settings");
    });

    test("without the hook server a custom profile's model picker joins only those hooks", async () => {
      const dir = await mkdtemp(join(tmpdir(), "nx-host-serverless-"));
      try {
        const guard = {
          matcher: "SendMessage",
          hooks: [{ type: "command", command: "agent.exe hook send-message" }],
        };
        const full = join(dir, "claude-settings.json");
        const serverless = join(dir, "claude-settings-serverless.json");
        await writeFile(full, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [] }] } }));
        await writeFile(serverless, JSON.stringify({ hooks: { PreToolUse: [guard] } }));
        const profile: AgentProfile = {
          id: "claude-default",
          agent: "claude",
          name: "",
          color: "blue",
          dir: "",
          connection: {
            method: "custom",
            baseUrl: "http://127.0.0.1:8080",
            auth: "bearer",
            defaultModel: "custom-model",
            models: [{ id: "custom-model", label: "Custom" }],
          },
        };
        const channel = new FakeChannel();
        channel.found = { path: "C:\\Users\\u\\.local\\bin\\claude.exe" };
        const host = new ChatHost({
          workspaceManager: {
            getAgentChannel: async () => channel,
            tryGetAgentChannel: async () => channel,
            onProviderReady: () => () => {},
            getSpawnHookInfo: async () => null,
            getWrapperBinDir: () => "C:\\Users\\u\\.nexus-code\\cli",
            getWrapperAgentBin: () => "C:\\Users\\u\\.nexus-code\\bin\\agent.exe",
            getWrapperShimDir: () => "C:\\Users\\u\\.nexus-code\\shim\\ws",
            isLocal: () => true,
          },
          broadcast: () => {},
          profile: (id) => (id === profile.id ? profile : null),
          connectionKey: async () => "sealed-key",
          windowsAgentFiles: async () => ({
            binDir: "C:\\Users\\u\\.nexus-code\\bin",
            settingsPath: full,
            serverlessSettingsPath: serverless,
          }),
        });
        expect(await host.start(WS, TAB, "C:\\repo", {})).toMatchObject({ ok: true });
        const start = startOf(channel);
        expect(start.args[0]).toBe("--settings");
        expect(JSON.parse(start.args[1] ?? "null")).toEqual({
          hooks: { PreToolUse: [guard] },
          modelPicker: {
            replaceBuiltInOptions: true,
            options: [{ model: "custom-model", label: "Custom" }],
          },
        });
        expect(start.env.NEXUS_AGENT_SOCKET).toBeUndefined();
        expect(start.env.NEXUS_CLAUDE_MODEL_PICKER).toBeUndefined();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("Windows instructions file", () => {
    function windowsHost(instructions: string, files: string[], removed: string[]) {
      const channel = new FakeChannel();
      channel.found = { path: "C:/Users/u/.local/bin/claude.exe" };
      channel.versionOutput = "2.1.321 (Claude Code)\n";
      const host = new ChatHost({
        workspaceManager: {
          getAgentChannel: async () => channel,
          tryGetAgentChannel: async () => channel,
          onProviderReady: () => () => {},
          getSpawnHookInfo: async () => null,
          getWrapperBinDir: () => null,
          getWrapperAgentBin: () => null,
          getWrapperShimDir: () => null,
          isLocal: () => true,
        },
        broadcast: () => {},
        windowsAgentFiles: async () => ({ binDir: "C:/bin" }),
        instructions: () => instructions,
        promptFiles: {
          write: async (_tab, text) => {
            files.push(text);
            return `C:/run/p${files.length}.txt`;
          },
          remove: async (file) => {
            removed.push(file);
          },
        },
      });
      return { channel, host };
    }
    const argsOf = (channel: FakeChannel) =>
      (channel.calls.find((c) => c.method === "chat.start")?.params as { args: string[] }).args;

    test("passes the merged prompt by file, and removes it when the tab closes", async () => {
      const files: string[] = [];
      const removed: string[] = [];
      const { channel, host } = windowsHost("Use Korean.", files, removed);
      await host.start(WS, TAB, "C:/repo", {});
      const args = argsOf(channel);
      expect(args).not.toContain("--append-system-prompt");
      expect(args[args.indexOf("--append-system-prompt-file") + 1]).toBe("C:/run/p1.txt");
      expect(files).toEqual([`${CLAUDE_TAB_PROMPT}\n\nUse Korean.`]);
      expect(removed).toEqual([]);
      await host.closeWorkspace(WS, channel);
      expect(removed).toEqual(["C:/run/p1.txt"]);
    });

    test("a restart writes a new file and removes the old one", async () => {
      const files: string[] = [];
      const removed: string[] = [];
      const { host } = windowsHost("A", files, removed);
      await host.start(WS, TAB, "C:/repo", {});
      await host.start(WS, TAB, "C:/repo", {});
      expect(files).toHaveLength(2);
      expect(removed).toEqual(["C:/run/p1.txt"]);
    });

    test("without instructions the prompt stays on the command line", async () => {
      const files: string[] = [];
      const { channel, host } = windowsHost("", files, []);
      await host.start(WS, TAB, "C:/repo", {});
      expect(files).toEqual([]);
      expect(argsOf(channel)).toContain("--append-system-prompt");
    });

    test("an unknown claude version keeps the argument, and a line too long is refused", async () => {
      const files: string[] = [];
      const { channel, host } = windowsHost('"'.repeat(20_000), files, []);
      channel.versionOutput = "not a version\n";
      const result = await host.start(WS, TAB, "C:/repo", {});
      expect(files).toEqual([]);
      expect(result.ok).toBe(false);
      expect(channel.calls.some((c) => c.method === "chat.start")).toBe(false);
    });
  });

  test("cli runs the claude the PATH has, in the folder", async () => {
    const { channel, host } = setup();
    await host.cli(WS, "/repo", { kind: "stop", id: "abc" });
    expect(channel.calls.find((c) => c.method === "chat.exec")?.params).toMatchObject({
      cwd: "/repo",
      program: "/home/u/.local/bin/claude",
      args: ["stop", "abc"],
      env: { PATH: "/home/u/.local/bin:/usr/bin" },
    });
    channel.found = { path: "" };
    await expect(host.cli(WS, "/repo", { kind: "agents" })).rejects.toThrow("not found");
  });

  test("cli receives the agent's timeout result after the child and its pipes are closed", async () => {
    jest.useFakeTimers();
    const { channel, host } = setup();
    const original = channel.call.bind(channel);
    const dispatched = Promise.withResolvers<void>();
    const result = { code: -1, stdout: "partial output", stderr: "", timedOut: true };
    channel.call = async <T>(method: string, params?: unknown, options?: AgentCallOptions) => {
      if (method !== "chat.exec") return original<T>(method, params);
      const { timeoutMs } = params as { timeoutMs: number };
      const command = Promise.withResolvers<T>();
      const reply = setTimeout(() => command.resolve(result as T), timeoutMs + 1_000);
      const cutoff = setTimeout(
        () => command.reject(new Error("agent request timed out")),
        options?.timeoutMs ?? 30_000,
      );
      dispatched.resolve();
      return command.promise.finally(() => {
        clearTimeout(reply);
        clearTimeout(cutoff);
      });
    };
    try {
      const pending = host.cli(WS, "/repo", { kind: "plugins" }).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await dispatched.promise;
      jest.advanceTimersByTime(31_000);
      expect(await pending).toEqual({ value: result });
    } finally {
      host.dispose();
      jest.useRealTimers();
    }
  });

  test("a Codex tab runs the app server of the codex the PATH has", async () => {
    const { channel, host } = setup();
    channel.found = { path: "/home/u/.local/bin/codex", envPath: "/home/u/.local/bin:/usr/bin" };
    channel.versionOutput = "codex-cli 0.166.0\n";
    const result = await host.startCodex(WS, TAB, "/repo", { resetLog: true });
    expect(result).toEqual({ ok: true, pid: 42, attached: false, version: "0.166.0" });
    expect(channel.calls.find((c) => c.method === "lsp.findBinary")?.params).toMatchObject({
      name: "codex",
    });
    expect(channel.calls.find((c) => c.method === "chat.start")?.params).toEqual({
      workspaceId: WS,
      tabId: TAB,
      tabGeneration: expect.any(String),
      cwd: "/repo",
      program: "/home/u/.local/bin/codex",
      args: ["app-server"],
      env: expect.objectContaining({
        PATH: "/home/u/.local/bin:/usr/bin",
        NEXUS_WRAPPER_SELF_DIR: "/home/u/.nexus-code/bin",
        NEXUS_TAB_ID: TAB,
        NEXUS_CLAUDE_TAB_ID: TAB,
        NEXUS_AGENT_BIN: "/home/u/.nexus-code/bin/agent",
        NEXUS_AGENT_SOCKET: "/tmp/h.sock",
        NEXUS_HOOK_TOKEN: "tok",
        BASH_ENV: "/home/u/.nexus-code/shim/ws/bashenv",
      }),
      resetLog: true,
    });
    const version = channel.calls.find((c) => c.method === "chat.exec")?.params as {
      env: Record<string, string>;
    };
    expect(version.env).toEqual({ PATH: "/home/u/.local/bin:/usr/bin" });
    channel.found = { path: "" };
    const missing = await host.startCodex(WS, TAB, "/repo", {});
    expect(missing.ok === false && missing.reason).toBe("not-found");
  });

  test("Codex turns carry host guidance alongside the original message", async () => {
    let enabled = true;
    const { channel, host } = setup({}, (workspace, tab) =>
      enabled ? { status: `guidance for ${workspace}/${tab}`, commands: "nexus help" } : undefined,
    );
    const message = { method: "turn/start", params: { input: [{ type: "text", text: "hi" }] } };
    await host.send(WS, TAB, message);
    expect(channel.calls.at(-1)).toEqual({
      method: "chat.send",
      params: {
        workspaceId: WS,
        tabId: TAB,
        message,
        codexContext: {
          files: CLAUDE_TAB_PROMPT,
          cli: { status: `guidance for ${WS}/${TAB}`, commands: "nexus help" },
        },
      },
    });
    enabled = false;
    await host.send(WS, TAB, message);
    expect(channel.calls.at(-1)?.params).toMatchObject({
      message,
      codexContext: { files: CLAUDE_TAB_PROMPT, cli: undefined },
    });
    for (const method of ["thread/start", "thread/resume", "thread/fork", "turn/steer"]) {
      await host.send(WS, TAB, { method });
      expect(channel.calls.at(-1)?.params).toEqual({
        workspaceId: WS,
        tabId: TAB,
        message: { method },
      });
    }
  });

  test("start says when claude is not found", async () => {
    const { channel, host } = setup();
    channel.found = { path: "" };
    const result = await host.start(WS, TAB, "/repo", {});
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toBe("not-found");
    expect(channel.calls.some((c) => c.method === "chat.start")).toBe(false);
  });

  test("relays only the workspace's own lines", async () => {
    const { channel, events, host } = setup();
    await host.start(WS, TAB, "/repo", {});
    channel.emit("chat.line", { workspaceId: WS, tabId: TAB, seq: 1, dir: "out", message: {} });
    channel.emit("chat.line", {
      workspaceId: "other",
      tabId: TAB,
      seq: 2,
      dir: "out",
      message: {},
    });
    channel.emit("chat.exit", { workspaceId: WS, tabId: TAB, code: 0 });
    expect(events.map((e) => e.event)).toEqual(["line", "exit"]);
  });

  test("tells the Claude status of turns that stopped short and of exits", async () => {
    const { channel, status, host } = setup();
    await host.start(WS, TAB, "/repo", {});
    const result = (message: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      channel.emit("chat.line", {
        workspaceId: WS,
        tabId: TAB,
        seq: 1,
        dir: "out",
        message: { type: "result", ...message },
        ...extra,
      });
    result({ subtype: "success", terminal_reason: "completed" });
    result({ subtype: "error_during_execution" });
    result({ subtype: "success", terminal_reason: "aborted_tools" });
    result({ subtype: "error_during_execution" }, { replay: true });
    channel.emit("chat.exit", { workspaceId: WS, tabId: TAB, code: 0 });
    expect(status).toEqual([
      `completed ${WS} ${TAB}`,
      `error ${WS} ${TAB}`,
      `interrupted ${WS} ${TAB}`,
      `exit ${WS} ${TAB}`,
    ]);
  });

  test("reports success, error and interruption when Claude sends only a result", async () => {
    const { channel, host, status } = setup();
    await host.start(WS, TAB, "/repo", {});
    for (const result of [
      { subtype: "success" },
      { subtype: "success", is_error: true },
      { subtype: "success", terminal_reason: "interrupted" },
    ]) {
      channel.emit("chat.line", {
        workspaceId: WS,
        tabId: TAB,
        dir: "out",
        message: { type: "result", ...result },
      });
    }
    expect(status).toEqual([
      `completed ${WS} ${TAB}`,
      `error ${WS} ${TAB}`,
      `interrupted ${WS} ${TAB}`,
    ]);
  });

  test("closing a chat during version discovery cancels its late spawn", async () => {
    const { host, channel } = setup();
    const version = Promise.withResolvers<void>();
    channel.versionWait = version.promise;
    const start = host.start(WS, TAB, "/repo", {});
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(channel.calls.some((call) => call.method === "chat.exec")).toBe(true);
    await host.call("close", { workspaceId: WS, tabId: TAB });
    version.resolve();
    expect(await start).toMatchObject({ ok: false });
    expect(channel.calls.some((call) => call.method === "chat.start")).toBe(false);
    expect(await host.start(WS, TAB, "/repo", {})).toMatchObject({ ok: true });
    const generation = (method: string) =>
      (channel.calls.find((call) => call.method === method)?.params as { tabGeneration?: string })
        ?.tabGeneration;
    const closed = generation("chat.close");
    expect(typeof closed).toBe("string");
    expect(generation("chat.start")).not.toBe(closed);
  });

  test("an old process exit and result leave the replacement's hook state alone", async () => {
    const { channel, host, status, events } = setup();
    await host.start(WS, TAB, "/repo", {});
    channel.emit("chat.line", {
      workspaceId: WS,
      tabId: TAB,
      dir: "sys",
      message: { event: "start", processGeneration: "new" },
    });
    channel.emit("chat.line", {
      workspaceId: WS,
      tabId: TAB,
      dir: "out",
      processGeneration: "old",
      message: { type: "result", subtype: "error" },
    });
    channel.emit("chat.exit", { workspaceId: WS, tabId: TAB, processGeneration: "old" });
    expect(status).toEqual([]);
    expect(events.map((event) => event.event)).toEqual(["line"]);
    channel.emit("chat.exit", { workspaceId: WS, tabId: TAB, processGeneration: "new" });
    expect(status).toEqual([`exit ${WS} ${TAB}`]);
  });

  test("removing a workspace sends chat.close and forgets its open tab intents", async () => {
    const { host, channel, status } = setup();
    await host.start(WS, TAB, "/repo", {});
    const generation = (
      channel.calls.find((call) => call.method === "chat.start")?.params as {
        tabGeneration: string;
      }
    ).tabGeneration;
    await host.closeWorkspace(WS, channel);
    expect(channel.calls.filter((call) => call.method === "chat.close")).toEqual([
      { method: "chat.close", params: { workspaceId: WS, tabId: TAB, tabGeneration: generation } },
    ]);
    expect(status).toEqual([`exit ${WS} ${TAB}`]);
    expect((host as unknown as { tabIntents: ReadonlyMap<string, unknown> }).tabIntents.size).toBe(
      0,
    );
  });

  test("removing a disconnected workspace forgets chats without connecting again", async () => {
    const lookup = mock(async () => {
      throw new Error("workspace offline");
    });
    const { host, channel, status } = setup({ tryGetAgentChannel: lookup });
    await host.startCodex(WS, TAB, "/repo", {});
    await host.closeWorkspace(WS, null);
    expect(lookup).not.toHaveBeenCalled();
    expect(channel.calls.some((call) => call.method === "chat.close")).toBe(false);
    expect(status).toEqual([`exit ${WS} ${TAB}`]);
    expect((host as unknown as { tabIntents: ReadonlyMap<string, unknown> }).tabIntents.size).toBe(
      0,
    );
  });

  test("reattach recognizes a missed start without reverting to an older replayed process", async () => {
    const { channel, host, status } = setup();
    await host.start(WS, TAB, "/repo", {});
    const start = (seq: number, generation: string, replay: boolean) =>
      channel.emit("chat.line", {
        workspaceId: WS,
        tabId: TAB,
        seq,
        replay,
        dir: "sys",
        message: { event: "start", processGeneration: generation },
      });
    start(1, "old", false);
    start(10, "current", true);
    start(1, "old", true);
    channel.emit("chat.exit", { workspaceId: WS, tabId: TAB, processGeneration: "current" });
    expect(status).toEqual([`exit ${WS} ${TAB}`]);
  });

  test("holds on reconnecting and resyncs when the agent is back", async () => {
    const { channel, events, host, providerReady } = setup();
    await host.start(WS, TAB, "/repo", {});
    channel.emitLifecycle({ type: "reconnecting", cause: null, hadEpoch: true });
    channel.emitLifecycle({ type: "ready", epoch: 1 } as ChannelLifecycleEvent);
    expect(events.map((e) => e.event)).toEqual(["held", "resync"]);

    channel.emitLifecycle({ type: "failure", error: new Error("x") });
    providerReady(WS);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events.map((e) => e.event)).toEqual(["held", "resync", "held", "resync"]);
  });

  test("a new agent for a workspace without Claude tabs is ignored", async () => {
    const { events, providerReady } = setup();
    providerReady(WS);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual([]);
  });
});

describe("attached files", () => {
  const OTHER = "w-removed";
  const ROOT = "/home/u/.nexus-code/attach";
  function cleanups() {
    const waiting: Array<{ host: string; workspaceId: string }> = [];
    return {
      waiting,
      attachCleanups: {
        add: (host: string, workspaceId: string) => waiting.push({ host, workspaceId }),
        waiting: (host: string) =>
          waiting.filter((entry) => entry.host === host).map((entry) => entry.workspaceId),
        remove: (host: string, workspaceId: string) => {
          const at = waiting.findIndex(
            (entry) => entry.host === host && entry.workspaceId === workspaceId,
          );
          if (at >= 0) waiting.splice(at, 1);
        },
      },
    };
  }
  function rooted(root: string | null = ROOT, options: Partial<ChatHostOptions> = {}) {
    const made = setup({ attachHost: () => "local" }, undefined, undefined, undefined, options);
    if (root === "unsupported-method" || root === "request-failed") {
      made.channel.attachRootError = root;
    } else {
      made.channel.attachRootAnswer = { root };
    }
    return made;
  }
  const callsOf = (channel: FakeChannel, method: string) =>
    channel.calls.filter((call) => call.method === method).map((call) => call.params);
  const agentCalls = (channel: FakeChannel) =>
    channel.calls.filter((call) => call.method !== "chat.attachRoot");

  test("closing a tab keeps its files; removing its workspace removes the folder", async () => {
    const { host, channel } = rooted();
    await host.start(WS, TAB, "/repo", {});
    await host.call("close", { workspaceId: WS, tabId: TAB });
    expect(callsOf(channel, "chat.close")).toEqual([
      expect.objectContaining({ workspaceId: WS, tabId: TAB, keepAttachments: true }),
    ]);

    await host.start(WS, TAB, "/repo", {});
    await host.closeWorkspace(WS, channel);
    const closes = callsOf(channel, "chat.close") as Array<Record<string, unknown>>;
    expect(closes).toHaveLength(2);
    expect(closes[1]?.keepAttachments).toBeUndefined();
    expect(callsOf(channel, "chat.removeAttachments")).toEqual([
      { workspaceId: WS, slots: [], all: true },
    ]);
  });

  test.each([
    [null, false],
    ["unsupported-method", false],
    ["request-failed", true],
  ] as const)("an agent whose root is %p keeps a closed tab's files: %p", async (root, kept) => {
    const { host, channel } = rooted(root);
    await host.start(WS, TAB, "/repo", {});
    await host.call("close", { workspaceId: WS, tabId: TAB });
    const [close] = callsOf(channel, "chat.close") as Array<Record<string, unknown>>;
    expect(close?.keepAttachments).toBe(kept ? true : undefined);
  });

  test("a prune tells the agent what to keep and for how long", async () => {
    const { host, channel } = rooted();
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [TAB], keepSlots: ["t/1"] });
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [], keepSlots: [], capOnly: true });
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [TAB] });
    expect(callsOf(channel, "chat.pruneAttachments")).toEqual([
      {
        workspaceId: WS,
        keepTabIds: [TAB],
        retain: { keep: ["t/1"], maxAgeMs: ATTACH_UNUSED_MS, maxBytes: ATTACH_ROOM_BYTES },
      },
      {
        workspaceId: WS,
        keepTabIds: [],
        retain: { keep: [], maxAgeMs: 0, maxBytes: ATTACH_ROOM_BYTES },
      },
    ]);
  });

  test.each([
    null,
    "unsupported-method",
  ] as const)("where the agent's root is %p, the files of tabs not open go, as they did", async (root) => {
    const { host, channel } = rooted(root);
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [TAB] });
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [TAB], capOnly: true });
    expect(callsOf(channel, "chat.pruneAttachments")).toEqual([
      { workspaceId: WS, keepTabIds: [TAB] },
    ]);
  });

  test.each([
    "\\\\server\\share\\u\\.nexus-code\\attach",
    "//server/share/u/.nexus-code/attach",
  ])("a root on a network share (%p) is as none: files go as tabs close and prune as they did", async (root) => {
    const { host, channel } = rooted(root);
    await host.start(WS, TAB, "/repo", {});
    await host.call("close", { workspaceId: WS, tabId: TAB });
    const [close] = callsOf(channel, "chat.close") as Array<Record<string, unknown>>;
    expect(close?.keepAttachments).toBeUndefined();

    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [TAB] });
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [TAB], capOnly: true });
    expect(callsOf(channel, "chat.pruneAttachments")).toEqual([
      { workspaceId: WS, keepTabIds: [TAB] },
    ]);
  });

  test("a removed workspace's folder waits no more on a host whose agent is one from before", async () => {
    const { waiting, attachCleanups } = cleanups();
    const { host, channel } = rooted(ROOT, { attachCleanups });
    await host.closeWorkspace(OTHER, null);
    expect(waiting).toEqual([{ host: "local", workspaceId: OTHER }]);
    channel.failures.set("chat.removeAttachments", "unsupported-method");
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [], keepSlots: [] });
    expect(waiting).toEqual([]);
    expect(callsOf(channel, "chat.pruneAttachments")).toHaveLength(1);
  });

  test("no prune when asking the agent for its root fails", async () => {
    const { host, channel } = rooted("request-failed");
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [TAB], keepSlots: [] });
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [TAB] });
    expect(callsOf(channel, "chat.pruneAttachments")).toEqual([]);
    expect(callsOf(channel, "chat.attachRoot")).toHaveLength(2);
  });

  test("a removed workspace's folder waits for its host's next prune when it cannot go now", async () => {
    const { waiting, attachCleanups } = cleanups();
    const { host, channel } = rooted(ROOT, { attachCleanups });
    await host.closeWorkspace(OTHER, null);
    expect(waiting).toEqual([{ host: "local", workspaceId: OTHER }]);

    channel.failures.set("chat.removeAttachments", "request-failed");
    await host.closeWorkspace("w-failed", channel);
    expect(waiting).toEqual([
      { host: "local", workspaceId: OTHER },
      { host: "local", workspaceId: "w-failed" },
    ]);

    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [], keepSlots: [] });
    expect(waiting).toEqual([
      { host: "local", workspaceId: OTHER },
      { host: "local", workspaceId: "w-failed" },
    ]);

    channel.failures.clear();
    channel.calls.length = 0;
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [TAB], keepSlots: ["t/1"] });
    expect(waiting).toEqual([]);
    expect(agentCalls(channel)).toEqual([
      { method: "chat.removeAttachments", params: { workspaceId: OTHER, slots: [], all: true } },
      {
        method: "chat.removeAttachments",
        params: { workspaceId: "w-failed", slots: [], all: true },
      },
      {
        method: "chat.pruneAttachments",
        params: {
          workspaceId: WS,
          keepTabIds: [TAB],
          retain: { keep: ["t/1"], maxAgeMs: ATTACH_UNUSED_MS, maxBytes: ATTACH_ROOM_BYTES },
        },
      },
    ]);
  });

  test("another host's removed workspaces wait for an agent there", async () => {
    const { waiting, attachCleanups } = cleanups();
    attachCleanups.add("ssh:u@h:22", OTHER);
    const { host, channel } = rooted(ROOT, { attachCleanups });
    await host.pruneAttachments({ workspaceId: WS, keepTabIds: [], keepSlots: [], capOnly: true });
    expect(waiting).toEqual([{ host: "ssh:u@h:22", workspaceId: OTHER }]);
    expect(agentCalls(channel)).toEqual([
      {
        method: "chat.pruneAttachments",
        params: {
          workspaceId: WS,
          keepTabIds: [],
          retain: { keep: [], maxAgeMs: 0, maxBytes: ATTACH_ROOM_BYTES },
        },
      },
    ]);
  });

  test.each([
    null,
    "unsupported-method",
  ] as const)("an agent whose root is %p kept nothing for a removed workspace", async (root) => {
    const { waiting, attachCleanups } = cleanups();
    const { host, channel } = rooted(root, { attachCleanups });
    await host.closeWorkspace(OTHER, channel);
    expect(callsOf(channel, "chat.removeAttachments")).toEqual([]);
    expect(waiting).toEqual([]);
  });

  test("a conversation's history slots are read in its profile's folder, none from an agent before", async () => {
    const profiles: Record<string, AgentProfile> = {
      "claude-p": {
        id: "claude-p",
        agent: "claude",
        name: "P",
        color: "blue",
        dir: "/profiles/claude-p",
        env: {},
      } as AgentProfile,
      "codex-p": {
        id: "codex-p",
        agent: "codex",
        name: "P",
        color: "blue",
        dir: "/profiles/codex-p",
        env: {},
      } as AgentProfile,
    };
    const { host, channel } = setup({}, undefined, undefined, (id) => profiles[id] ?? null);
    channel.historySlotsAnswer = { found: true, slots: ["t/1", 7, "x".repeat(301), "u/2"] };
    const told = { slots: ["t/1", "u/2"], found: true, truncated: false };
    expect(await host.historySlots(WS, "claude", "session-1", "claude-p")).toEqual(told);
    expect(await host.historySlots(WS, "codex", "thread-1", "codex-p")).toEqual(told);
    expect(callsOf(channel, "chat.historySlots")).toEqual([
      { workspaceId: WS, sessionId: "session-1", configDir: "/profiles/claude-p" },
      { workspaceId: WS, threadId: "thread-1", codexHome: "/profiles/codex-p" },
    ]);
    const none = { slots: [], found: true, truncated: false };
    expect(await host.historySlots(WS, "claude", "s", "codex-p")).toEqual(none);
    expect(await host.historySlots(WS, "codex", "t", "gone")).toEqual(none);
    expect(callsOf(channel, "chat.historySlots")).toHaveLength(2);
    channel.historySlotsAnswer = { found: false, slots: [] };
    expect(await host.historySlots(WS, "claude", "session-1")).toEqual({
      slots: [],
      found: false,
      truncated: false,
    });
    channel.historySlotsAnswer = { found: true, slots: ["t/1"], truncated: true };
    expect(await host.historySlots(WS, "claude", "session-1")).toEqual({
      slots: ["t/1"],
      found: true,
      truncated: true,
    });

    channel.failures.set("chat.historySlots", "unsupported-method");
    expect(await host.historySlots(WS, "claude", "session-1")).toEqual(none);
    channel.failures.set("chat.historySlots", "request-failed");
    await expect(host.historySlots(WS, "claude", "session-1")).rejects.toThrow();
  });

  test("touching slots skips an empty list and an agent from before", async () => {
    const { host, channel } = setup();
    await host.attachmentCall("touchAttachments", { workspaceId: WS, slots: [] });
    expect(channel.calls).toEqual([]);

    channel.failures.set("chat.touchAttachments", "unsupported-method");
    await host.attachmentCall("touchAttachments", { workspaceId: WS, slots: ["t/1"] });
    channel.failures.set("chat.touchAttachments", "request-failed");
    await expect(
      host.attachmentCall("touchAttachments", { workspaceId: WS, slots: ["t/1"] }),
    ).rejects.toThrow("chat.touchAttachments failed");
  });
});

describe("a deleted conversation's files", () => {
  const profile = (id: string, agent: "claude" | "codex", dir: string) =>
    ({ id, agent, name: id, color: "blue", dir, env: {} }) as AgentProfile;
  const PROFILES = [
    profile("claude", "claude", ""),
    profile("claude-p", "claude", "/profiles/claude-p"),
    profile("claude-same", "claude", "/profiles/claude-p"),
    profile("codex", "codex", ""),
    profile("codex-p", "codex", "/profiles/codex-p"),
  ];
  const byId = (id: string) => PROFILES.find((p) => p.id === id) ?? null;

  test("go only where no conversation of any profile names them", async () => {
    const { host, channel } = setup({}, undefined, undefined, byId, {
      profiles: () => PROFILES,
    });
    await host.removeConversationAttachments({ workspaceId: WS, slots: [] });
    expect(channel.calls).toEqual([]);

    await host.removeConversationAttachments({ workspaceId: WS, slots: ["t/1"] });
    await host.removeConversationAttachments({
      workspaceId: WS,
      slots: ["t/2"],
      exceptThread: { threadId: "thread-1", profileId: "codex-p" },
    });
    await host.removeConversationAttachments({
      workspaceId: WS,
      slots: ["t/3"],
      exceptThread: { threadId: "thread-2" },
    });
    const looked = {
      claudeDirs: ["", "/profiles/claude-p"],
      codexHomes: ["", "/profiles/codex-p"],
    };
    expect(channel.calls).toEqual([
      {
        method: "chat.removeUnnamedAttachments",
        params: { workspaceId: WS, slots: ["t/1"], ...looked },
      },
      {
        method: "chat.removeUnnamedAttachments",
        params: {
          workspaceId: WS,
          slots: ["t/2"],
          ...looked,
          exceptThreadId: "thread-1",
          exceptCodexHome: "/profiles/codex-p",
        },
      },
      {
        method: "chat.removeUnnamedAttachments",
        params: {
          workspaceId: WS,
          slots: ["t/3"],
          ...looked,
          exceptThreadId: "thread-2",
          exceptCodexHome: "",
        },
      },
    ]);
  });

  test("stay when the agent is one from before, or cannot read every history", async () => {
    const { host, channel } = setup({}, undefined, undefined, byId, {
      profiles: () => PROFILES,
    });
    channel.failures.set("chat.removeUnnamedAttachments", "unsupported-method");
    await host.removeConversationAttachments({ workspaceId: WS, slots: ["t/1"] });
    channel.failures.set("chat.removeUnnamedAttachments", "request-failed");
    await expect(
      host.removeConversationAttachments({ workspaceId: WS, slots: ["t/1"] }),
    ).rejects.toThrow();
    expect(channel.calls.map((call) => call.method)).toEqual([
      "chat.removeUnnamedAttachments",
      "chat.removeUnnamedAttachments",
    ]);
  });

  test("with no list of profiles, the default folders are looked at", async () => {
    const { host, channel } = setup();
    await host.removeConversationAttachments({ workspaceId: WS, slots: ["t/1"] });
    expect(channel.calls).toEqual([
      {
        method: "chat.removeUnnamedAttachments",
        params: { workspaceId: WS, slots: ["t/1"], claudeDirs: [""], codexHomes: [""] },
      },
    ]);
  });
});

describe("launch preparation", () => {
  const RUN = "run-1";
  const READER_HOME = "/home/u/.codex-run";

  function launchSetup(profiles: AgentProfile[], key: string | undefined) {
    let channel: FakeChannel | undefined;
    const made = setup(
      {
        peekAgentChannel: async () => channel ?? null,
        getWrapperBinDir: () => null,
      },
      undefined,
      undefined,
      (id) => profiles.find((profile) => profile.id === id) ?? null,
      {
        connectionKey: async () => key,
        printRunSource: () => ({
          program: "codex",
          running: false,
          sessionId: "th-1",
          home: READER_HOME,
          cwd: "/repo",
        }),
      },
    );
    channel = made.channel;
    const starts = () =>
      made.channel.calls
        .filter(({ method }) => method === "chat.start")
        .map(({ params }) => params as { program: string; env: Record<string, string> });
    const searches = () =>
      made.channel.calls
        .filter(({ method }) => method === "lsp.findBinary")
        .map(({ params }) => params as { name: string; dir: string; searchPath?: string });
    return { ...made, starts, searches };
  }

  function apiKeyProfile(agent: "claude" | "codex"): AgentProfile {
    return {
      id: `${agent}-default`,
      agent,
      name: "",
      color: "blue",
      dir: "",
      env: { PATH: `/profile/${agent}/bin`, PROFILE_ONLY: agent },
      connection: { method: "api-key" },
    };
  }

  test("Claude, Codex and a run's reader start from the same profile and PATH, only tabs with the key", async () => {
    const { host, channel, starts, searches } = launchSetup(
      [apiKeyProfile("claude"), apiKeyProfile("codex")],
      "test-key",
    );
    channel.found = { path: "/found/agent", envPath: "/found/bin" };
    expect(await host.start(WS, TAB, "/repo", {})).toMatchObject({ ok: true });
    expect(await host.startCodex(WS, TAB, "/repo", {})).toMatchObject({ ok: true });
    expect(await host.startPrintRunReader(WS, TAB, RUN)).toMatchObject({ ok: true });

    expect(searches()).toEqual([
      { name: "claude", dir: "/repo", searchPath: "/profile/claude/bin" },
      { name: "codex", dir: "/repo", searchPath: "/profile/codex/bin" },
      { name: "codex", dir: "/repo", searchPath: "/profile/codex/bin" },
    ]);
    const [claude, codex, reader] = starts();
    for (const [agent, start] of [
      ["claude", claude],
      ["codex", codex],
      ["codex", reader],
    ] as const) {
      expect(start.program).toBe("/found/agent");
      expect(start.env.PATH).toBe(`/profile/${agent}/bin`);
      expect(start.env.PROFILE_ONLY).toBe(agent);
    }
    expect(claude.env.ANTHROPIC_API_KEY === "test-key").toBe(true);
    const codexKeyEnv = Object.keys(codex.env).filter((name) => codex.env[name] === "test-key");
    expect(codexKeyEnv.length).toBe(1);
    expect(codexKeyEnv.some((name) => name in reader.env)).toBe(false);
    expect(reader.env.CODEX_HOME).toBe(READER_HOME);
    expect(codex.env).not.toHaveProperty("CODEX_HOME");
    const versionProbes = channel.calls.filter(({ method }) => method === "chat.exec");
    expect(versionProbes.length).toBe(2);
  });

  test("a missing API key stops Claude and Codex the same way, and a reader, which only reads, starts", async () => {
    const { host, channel, starts } = launchSetup(
      [apiKeyProfile("claude"), apiKeyProfile("codex")],
      undefined,
    );
    const claude = await host.start(WS, TAB, "/repo", {});
    const codex = await host.startCodex(WS, TAB, "/repo", {});
    expect(claude).toMatchObject({ ok: false, reason: "failed" });
    expect(codex).toEqual(claude);
    expect(
      channel.calls.some(({ method }) => method === "lsp.findBinary" || method === "chat.start"),
    ).toBe(false);
    expect(await host.startPrintRunReader(WS, TAB, RUN)).toMatchObject({ ok: true });
    expect(starts().map(({ env }) => env.CODEX_HOME)).toEqual([READER_HOME]);
  });

  test("a reader of a run in a Codex tab on another profile uses that profile and the run's home", async () => {
    const work: AgentProfile = {
      id: "codex-work",
      agent: "codex",
      name: "Work",
      color: "green",
      dir: "",
      env: { PATH: "/profile/work/bin", PROFILE_ONLY: "work" },
    };
    const { host, starts, searches } = launchSetup([apiKeyProfile("codex"), work], undefined);
    expect(await host.startCodex(WS, TAB, "/repo", { profileId: work.id })).toMatchObject({
      ok: true,
    });
    expect(await host.startPrintRunReader(WS, TAB, RUN)).toMatchObject({ ok: true });
    expect(searches().map(({ searchPath }) => searchPath)).toEqual([
      "/profile/work/bin",
      "/profile/work/bin",
    ]);
    const reader = starts()[1];
    expect(reader.env.PROFILE_ONLY).toBe("work");
    expect(reader.env.PATH).toBe("/profile/work/bin");
    expect(reader.env.CODEX_HOME).toBe(READER_HOME);
  });

  test("a reader of a run in a Codex tab whose profile was removed since uses the default profile", async () => {
    const work: AgentProfile = {
      id: "codex-work",
      agent: "codex",
      name: "Work",
      color: "green",
      dir: "",
      env: { PATH: "/profile/work/bin", PROFILE_ONLY: "work" },
    };
    const profiles = [apiKeyProfile("codex"), work];
    const { host, starts, searches } = launchSetup(profiles, undefined);
    expect(await host.startCodex(WS, TAB, "/repo", { profileId: work.id })).toMatchObject({
      ok: true,
    });
    profiles.splice(profiles.indexOf(work), 1);
    expect(await host.startPrintRunReader(WS, TAB, RUN)).toMatchObject({ ok: true });
    expect(searches().map(({ searchPath }) => searchPath)).toEqual([
      "/profile/work/bin",
      "/profile/codex/bin",
    ]);
    const reader = starts()[1];
    expect(reader.env.PROFILE_ONLY).toBe("codex");
    expect(reader.env.CODEX_HOME).toBe(READER_HOME);
  });

  test("a missing or wrong-agent profile stops each path with the same message", async () => {
    const wrongCodexDefault: AgentProfile = { ...apiKeyProfile("claude"), id: "codex-default" };
    const { host, channel } = launchSetup([wrongCodexDefault], "test-key");
    const claude = await host.start(WS, TAB, "/repo", {}, "missing");
    const codex = await host.startCodex(WS, TAB, "/repo", { profileId: "missing" });
    expect(claude).toEqual({
      ok: false,
      reason: "failed",
      message: "Profile missing was not found",
    });
    expect(codex).toEqual(claude);

    await host.start(WS, TAB, "/repo", {}, "claude-default");
    channel.calls.length = 0;
    const wrong = {
      ok: false,
      reason: "failed",
      message: "Profile codex-default does not belong to codex",
    };
    expect(await host.startCodex(WS, TAB, "/repo", {})).toEqual(wrong);
    expect(await host.startPrintRunReader(WS, TAB, RUN)).toEqual(wrong);
    expect(channel.calls.some(({ method }) => method === "chat.start")).toBe(false);
  });
});

describe("the mode new conversations start in", () => {
  test("goes into the settings file, the rest of it kept", async () => {
    const { host, channel } = setup();
    channel.settings.text =
      '{\n    "env": { "A": "1" },\n    "permissions": { "allow": ["Read"] }\n}\n';
    await host.setClaudePermissionMode(WS, "bypassPermissions");
    expect(JSON.parse(channel.settings.text)).toEqual({
      env: { A: "1" },
      permissions: { allow: ["Read"], defaultMode: "bypassPermissions" },
    });
    await host.setClaudePermissionMode(WS, "default");
    expect(JSON.parse(channel.settings.text)).toEqual({
      env: { A: "1" },
      permissions: { allow: ["Read"] },
    });
  });

  test("is written again over what someone else saved meanwhile, and a broken file is left", async () => {
    const { host, channel } = setup();
    channel.settings.changedBy = ['{"model":"opus"}'];
    await host.setClaudePermissionMode(WS, "plan");
    expect(JSON.parse(channel.settings.text ?? "")).toEqual({
      model: "opus",
      permissions: { defaultMode: "plan" },
    });
    channel.settings.text = "{ broken";
    await expect(host.setClaudePermissionMode(WS, "auto")).rejects.toThrow();
    expect(channel.settings.text).toBe("{ broken");
  });
});
