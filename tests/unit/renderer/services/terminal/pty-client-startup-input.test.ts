import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test";

const writes: string[] = [];
const spawns: Record<string, unknown>[] = [];
let spawnGate: Promise<void> | null = null;
let shellPath = "/bin/zsh";
const listeners = new Map<string, (args: Record<string, unknown>) => void>();

mock.module("../../../../../src/renderer/ipc/client", () => ({
  ipcCallResult: mock(async (_channel: string, method: string, args: { data?: string }) => {
    if (method === "spawn") spawns.push(args as Record<string, unknown>);
    if (method === "write") writes.push(args.data ?? "");
    if (method === "spawn" && spawnGate) await spawnGate;
    const value = method === "spawn" ? { pid: 1, shellPath } : undefined;
    return { ok: true as const, value };
  }),
  ipcListen: (
    _channel: string,
    event: string,
    callback: (args: Record<string, unknown>) => void,
  ) => {
    listeners.set(event, callback);
    return () => listeners.delete(event);
  },
  unwrapIpcResult: (result: { value: unknown }) => result.value,
}));

const {
  createPtyClient,
  queueStartupInput,
  STARTUP_INPUT_MAX_WAIT_MS,
  STARTUP_INPUT_PROMPT_WAIT_MS,
  STARTUP_INPUT_QUIET_MS,
} = await import("../../../../../src/renderer/services/terminal/pty-client");
const { quoteShellArgument } = await import(
  "../../../../../src/renderer/services/terminal/shell-quote"
);

let tab = 0;
let tabId = "";

function emit(event: "data" | "exit", args: Record<string, unknown> = {}): void {
  listeners.get(event)?.({ workspaceId: "ws", tabId, chunk: "\x1b[?2004h% ", code: 0, ...args });
}

function client() {
  return createPtyClient({ workspaceId: "ws", tabId, cwd: "/", onData() {}, onExit() {} });
}

beforeEach(() => {
  jest.useFakeTimers();
  writes.length = 0;
  spawns.length = 0;
  shellPath = "/bin/zsh";
  tabId = `tab-${++tab}`;
  queueStartupInput("ws", tabId, (shellPath) => `claude ${shellPath}\r`);
});

afterEach(() => {
  jest.useRealTimers();
});

describe("queueStartupInput", () => {
  it("types the input once the shell has printed and gone quiet", async () => {
    const pty = client();
    await pty.spawn({ cols: 80, rows: 24 });

    emit("data");
    jest.advanceTimersByTime(STARTUP_INPUT_QUIET_MS - 1);
    emit("data");
    jest.advanceTimersByTime(STARTUP_INPUT_QUIET_MS - 1);
    expect(writes).toEqual([]);

    jest.advanceTimersByTime(1);
    expect(writes).toEqual(["claude /bin/zsh\r"]);

    emit("data");
    jest.advanceTimersByTime(STARTUP_INPUT_MAX_WAIT_MS);
    expect(writes).toEqual(["claude /bin/zsh\r"]);
    pty.dispose();
  });

  it("types it when the prompt came before the spawn finished", async () => {
    let finishSpawn = () => {};
    spawnGate = new Promise((resolve) => {
      finishSpawn = resolve;
    });
    const pty = client();
    const spawned = pty.spawn({ cols: 80, rows: 24 });
    emit("data");
    jest.advanceTimersByTime(STARTUP_INPUT_QUIET_MS);
    expect(writes).toEqual([]);

    finishSpawn();
    spawnGate = null;
    await spawned;
    expect(writes).toEqual(["claude /bin/zsh\r"]);
    pty.dispose();
  });

  it("stops waiting for a shell that keeps printing or never does", async () => {
    shellPath = "/bin/bash";
    const pty = client();
    await pty.spawn({ cols: 80, rows: 24 });

    jest.advanceTimersByTime(STARTUP_INPUT_MAX_WAIT_MS - 1);
    expect(writes).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(writes).toEqual(["claude /bin/bash\r"]);
    pty.dispose();
  });

  it("a shell without a line editor signal gets the input once it is quiet", async () => {
    shellPath = "/bin/bash";
    const pty = client();
    await pty.spawn({ cols: 80, rows: 24 });
    emit("data", { chunk: "$ " });
    jest.advanceTimersByTime(STARTUP_INPUT_QUIET_MS);
    expect(writes).toEqual(["claude /bin/bash\r"]);
    pty.dispose();
  });

  it("does not type into a question asked while the shell starts", async () => {
    const pty = client();
    await pty.spawn({ cols: 80, rows: 24 });
    emit("data", { chunk: "Would you like to update? [Y/n] " });
    jest.advanceTimersByTime(STARTUP_INPUT_MAX_WAIT_MS);
    expect(writes).toEqual([]);

    emit("data", { chunk: "\r\n\x1b[?20" });
    emit("data", { chunk: "04h% " });
    jest.advanceTimersByTime(STARTUP_INPUT_QUIET_MS);
    expect(writes).toEqual(["claude /bin/zsh\r"]);
    pty.dispose();
  });

  it("types anyway when the line editor never shows", async () => {
    const pty = client();
    await pty.spawn({ cols: 80, rows: 24 });
    emit("data", { chunk: "% " });
    jest.advanceTimersByTime(STARTUP_INPUT_PROMPT_WAIT_MS - 1);
    expect(writes).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(writes).toEqual(["claude /bin/zsh\r"]);
    pty.dispose();
  });

  it("starts a shell that will be given a command without its framework's update question", async () => {
    const pty = client();
    await pty.spawn({ cols: 80, rows: 24 });
    expect(spawns[0]?.env).toEqual({ DISABLE_AUTO_UPDATE: "true" });
    pty.dispose();

    tabId = `tab-${++tab}`;
    const plain = client();
    await plain.spawn({ cols: 80, rows: 24 });
    expect(spawns[1]?.env).toBeUndefined();
    plain.dispose();
  });

  it("drops the input of a session that ended first", async () => {
    const pty = client();
    await pty.spawn({ cols: 80, rows: 24 });
    emit("exit");

    jest.advanceTimersByTime(STARTUP_INPUT_PROMPT_WAIT_MS);
    expect(writes).toEqual([]);
    pty.dispose();
  });
});

describe("quoteShellArgument", () => {
  const text = `it's "done" $HOME`;

  it("single-quotes for POSIX shells and remote terminals", () => {
    expect(quoteShellArgument(text, "/bin/zsh")).toBe(`'it'\\''s "done" $HOME'`);
    expect(quoteShellArgument(text)).toBe(`'it'\\''s "done" $HOME'`);
  });

  it("doubles single quotes for PowerShell 7", () => {
    expect(quoteShellArgument(text, "C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toBe(
      `'it''s "done" $HOME'`,
    );
  });

  describe("Windows PowerShell", () => {
    const powershell = "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

    it("also escapes double quotes for the program's command line", () => {
      expect(quoteShellArgument(text, powershell)).toBe(`'it''s \\"done\\" $HOME'`);
    });

    it("doubles the backslashes before a double quote", () => {
      expect(quoteShellArgument('say \\"hi\\"', powershell)).toBe(`'say \\\\\\"hi\\\\\\"'`);
    });

    it("doubles the trailing backslashes only when the argument has whitespace", () => {
      expect(quoteShellArgument("open C:\\dir\\", powershell)).toBe("'open C:\\dir\\\\'");
      expect(quoteShellArgument("C:\\dir\\", powershell)).toBe("'C:\\dir\\'");
    });
  });

  describe("cmd", () => {
    const cmd = "C:\\Windows\\System32\\cmd.exe";

    it("doubles double quotes", () => {
      expect(quoteShellArgument(text, cmd)).toBe(`"it's ""done"" $HOME"`);
    });

    it("doubles the backslashes before a double quote and at the end", () => {
      expect(quoteShellArgument('say \\"hi\\"', cmd)).toBe(`"say \\\\""hi\\\\"""`);
      expect(quoteShellArgument("open C:\\dir\\", cmd)).toBe(`"open C:\\dir\\\\"`);
    });

    it("leaves each percent sign outside the quotes behind a caret", () => {
      expect(quoteShellArgument("%USERNAME% is 100% here", cmd)).toBe(
        `""^%"USERNAME"^%" is 100"^%" here"`,
      );
    });
  });

  it("keeps the argument on one line", () => {
    expect(quoteShellArgument("a\r\nb\nc", "/bin/bash")).toBe("'a b c'");
  });
});
