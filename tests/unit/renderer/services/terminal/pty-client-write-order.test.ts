import { beforeEach, describe, expect, it, mock } from "bun:test";

interface WriteCall {
  readonly tabId: string;
  readonly data: string;
  settle(outcome?: "rejected" | "failed"): void;
}

const writes: WriteCall[] = [];
const resizes: unknown[] = [];
const spawns: Array<(ok: boolean) => void> = [];
const restoredListeners = new Set<(args: unknown) => void>();

mock.module("../../../../../src/renderer/ipc/client", () => ({
  ipcCallResult: mock((_channel: string, method: string, args: { tabId: string; data: string }) => {
    if (method === "resize") resizes.push(args);
    if (method === "spawn") {
      return new Promise((resolve, reject) => {
        spawns.push((ok) =>
          ok ? resolve({ ok: true, value: { pid: 1 } }) : reject(new Error("no shell")),
        );
      });
    }
    if (method !== "write") return Promise.resolve({ ok: true as const, value: undefined });
    return new Promise((resolve, reject) => {
      writes.push({
        tabId: args.tabId,
        data: args.data,
        settle: (outcome) => {
          if (outcome === "rejected") reject(new Error("agent gone"));
          else if (outcome === "failed")
            resolve({ ok: false, kind: "terminal-input-failed", message: "PTY closed" });
          else resolve({ ok: true, value: undefined });
        },
      });
    });
  }),
  ipcListen: (_channel: string, event: string, listener: (args: unknown) => void) => {
    if (event === "restored") restoredListeners.add(listener);
    return () => restoredListeners.delete(listener);
  },
  unwrapIpcResult: (result: { value: unknown }) => result.value,
}));

const { createPtyClient, forgetSession, writeSession } = await import(
  "../../../../../src/renderer/services/terminal/pty-client"
);

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  writes.length = 0;
  resizes.length = 0;
  spawns.length = 0;
});

describe("writeSession", () => {
  it("sends input that arrives during a write after it, in one write", async () => {
    writeSession("ws", "tab-a", "한");
    writeSession("ws", "tab-a", "\r");
    writeSession("ws", "tab-a", "ls");
    expect(writes.map((w) => w.data)).toEqual(["한"]);

    writes[0].settle();
    await flush();
    expect(writes.map((w) => w.data)).toEqual(["한", "\rls"]);

    writes[1].settle();
    await flush();
    writeSession("ws", "tab-a", "x");
    expect(writes.map((w) => w.data)).toEqual(["한", "\rls", "x"]);
    writes[2].settle();
  });

  it("does not hold one session's input behind another's", () => {
    writeSession("ws", "tab-b", "a");
    writeSession("ws", "tab-c", "b");
    expect(writes.map((w) => [w.tabId, w.data])).toEqual([
      ["tab-b", "a"],
      ["tab-c", "b"],
    ]);
    for (const write of writes) write.settle();
  });

  for (const outcome of ["failed", "rejected"] as const) {
    it(`drops queued Enter after a ${outcome} write, then accepts newly typed input`, async () => {
      writeSession("ws", `tab-${outcome}`, "한");
      writeSession("ws", `tab-${outcome}`, "\r");
      writes[0].settle(outcome);
      await flush();
      expect(writes.map((w) => w.data)).toEqual(["한"]);

      writeSession("ws", `tab-${outcome}`, "new");
      expect(writes.map((w) => w.data)).toEqual(["한", "new"]);
      writes[1].settle();
    });
  }

  it("keeps pending input for a reopened session separate from the previous write", async () => {
    writeSession("ws", "reopen", "old");
    writeSession("ws", "reopen", "old suffix");
    forgetSession("ws", "reopen");

    writeSession("ws", "reopen", "new");
    writeSession("ws", "reopen", "new suffix");
    expect(writes.map((w) => w.data)).toEqual(["old", "new"]);
    writes[0].settle("rejected");
    await flush();
    expect(writes.map((w) => w.data)).toEqual(["old", "new"]);
    writes[1].settle();
    await flush();
    expect(writes.map((w) => w.data)).toEqual(["old", "new", "new suffix"]);
    writes[2].settle();
  });
});

describe("a shell that is still starting", () => {
  const client = (tabId: string) =>
    createPtyClient({ workspaceId: "ws", tabId, cwd: "/", onData: () => {}, onExit: () => {} });

  it("gets what was typed and its last size once it runs", async () => {
    const pty = client("starting");
    const spawned = pty.spawn({ cols: 80, rows: 24 });
    pty.write("ls");
    pty.write("\r");
    pty.resize({ cols: 90, rows: 24 });
    pty.resize({ cols: 100, rows: 30 });
    await flush();
    expect(writes).toEqual([]);
    expect(resizes).toEqual([]);

    spawns[0](true);
    await spawned;
    await flush();
    expect(resizes).toEqual([{ workspaceId: "ws", tabId: "starting", cols: 100, rows: 30 }]);
    expect(writes.map((w) => w.data)).toEqual(["ls"]);
    writes[0].settle();
    await flush();
    expect(writes.map((w) => w.data)).toEqual(["ls", "\r"]);
    writes[1].settle();
    pty.dispose();
    forgetSession("ws", "starting");
  });

  it("that never starts gets nothing", async () => {
    const pty = client("failing");
    const spawned = pty.spawn({ cols: 80, rows: 24 })?.catch(() => "failed");
    pty.write("ls\r");
    pty.resize({ cols: 90, rows: 24 });
    spawns[0](false);
    expect(await spawned).toBe("failed");
    await flush();
    expect(writes).toEqual([]);
    expect(resizes).toEqual([]);
    pty.dispose();
  });

  it("does not lose the shell opened after it was closed", async () => {
    const pty = client("closed");
    const first = pty.spawn({ cols: 80, rows: 24 });
    forgetSession("ws", "closed");
    const second = pty.spawn({ cols: 80, rows: 24 });
    pty.write("x");
    spawns[0](true);
    await first;
    await flush();
    expect(writes).toEqual([]);
    spawns[1](true);
    await second;
    await flush();
    expect(writes.map((w) => w.data)).toEqual(["x"]);
    writes[0].settle();
    pty.dispose();
    forgetSession("ws", "closed");
  });
});

it("a reconnected terminal is told the size it has now", async () => {
  const pty = createPtyClient({
    workspaceId: "ws",
    tabId: "back",
    cwd: "/",
    onData: () => {},
    onExit: () => {},
  });
  pty.resize({ cols: 70, rows: 20 });
  for (const listener of restoredListeners) listener({ workspaceId: "ws", tabId: "other" });
  expect(resizes).toHaveLength(1);
  for (const listener of restoredListeners) listener({ workspaceId: "ws", tabId: "back" });
  expect(resizes).toEqual([
    { workspaceId: "ws", tabId: "back", cols: 70, rows: 20 },
    { workspaceId: "ws", tabId: "back", cols: 70, rows: 20 },
  ]);
  pty.dispose();
  expect(restoredListeners.size).toBe(0);
});
