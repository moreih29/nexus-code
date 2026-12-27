import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

const mockIpcCallResult = mock((_channel: string, _method: string, _args: unknown) =>
  Promise.resolve({ ok: true as const, value: undefined }),
);

mock.module("../../../../../src/renderer/ipc/client", () => ({
  ipcCallResult: mockIpcCallResult,
  ipcListen: () => () => {},
  canUseIpcBridge: () => false,
}));

const {
  __cancelPendingSavesForTests,
  ensureRoot,
  forgetFilesWorkspace,
  loadChildren,
  refresh,
  retainPanelDirectoryWatch,
  reveal,
  toggleExpand,
} = await import("../../../../../src/renderer/state/operations/files");
const { handleFsChanged, useFilesStore } = await import(
  "../../../../../src/renderer/state/stores/files"
);

import type { ToastInput } from "../../../../../src/renderer/components/ui/toast";
import { watchToasts } from "../../../../../src/renderer/components/ui/toast";
import type { DirEntry } from "../../../../../src/shared/fs/types";

beforeEach(() => {
  useFilesStore.setState(useFilesStore.getInitialState());
  mockIpcCallResult.mockClear();
});

afterEach(() => {
  __cancelPendingSavesForTests();
  useFilesStore.setState(useFilesStore.getInitialState());
});

const WS_ID = "00000000-0000-0000-0000-000000000002";
const ROOT = "/test/workspace";

function dirEntry(name: string, type: DirEntry["type"] = "file"): DirEntry {
  return { name, type };
}

function setupReaddir(responses: Record<string, DirEntry[]>) {
  mockIpcCallResult.mockImplementation(
    (_channel: string, method: string, args: { workspaceId: string; relPath: string }) => {
      if (method === "getExpanded")
        return Promise.resolve({ ok: true as const, value: { relPaths: [] } });
      if (method === "readdir")
        return Promise.resolve({ ok: true as const, value: responses[args.relPath] ?? [] });
      return Promise.resolve({ ok: true as const, value: undefined });
    },
  );
}

describe("ensureRoot: initializes tree and calls IPC", () => {
  it("does not recreate a removed workspace when its saved folders arrive", async () => {
    setupReaddir({});
    const pending = ensureRoot(WS_ID, ROOT);
    forgetFilesWorkspace(WS_ID);
    await pending;
    expect(useFilesStore.getState().trees.has(WS_ID)).toBe(false);
    expect(callsOf("watch")).toHaveLength(0);
    expect(callsOf("readdir")).toHaveLength(0);
  });

  it("prunes persisted rels whose fs.watch returns NOT_FOUND (stale-row cleanup)", async () => {
    const setExpandedCalls: string[][] = [];

    mockIpcCallResult.mockImplementation(
      (
        _ch: string,
        method: string,
        args: { workspaceId: string; relPath?: string; relPaths?: string[] },
      ) => {
        if (method === "getExpanded") {
          return Promise.resolve({
            ok: true as const,
            value: { relPaths: ["good", "stale"] },
          });
        }
        if (method === "readdir") {
          if (args.relPath === "") {
            return Promise.resolve({
              ok: true as const,
              value: [{ name: "good", type: "dir" } as DirEntry],
            });
          }
          if (args.relPath === "good") {
            return Promise.resolve({ ok: true as const, value: [] });
          }
          return Promise.resolve({ ok: true as const, value: [] });
        }
        if (method === "watch") {
          if (args.relPath === "stale") {
            return Promise.resolve({
              ok: false as const,
              kind: "fs-error",
              message: "NOT_FOUND: /test/workspace/stale",
            });
          }
          return Promise.resolve({ ok: true as const, value: undefined });
        }
        if (method === "setExpanded") {
          setExpandedCalls.push(args.relPaths ?? []);
          return Promise.resolve({ ok: true as const, value: undefined });
        }
        return Promise.resolve({ ok: true as const, value: undefined });
      },
    );

    await ensureRoot(WS_ID, ROOT);

    const tree = useFilesStore.getState().trees.get(WS_ID);
    expect(tree?.expanded.has(`${ROOT}/stale`)).toBe(false);
    expect(tree?.expanded.has(`${ROOT}/good`)).toBe(true);

    expect(setExpandedCalls.length).toBeGreaterThan(0);
    const lastSave = setExpandedCalls[setExpandedCalls.length - 1];
    expect(lastSave).toContain("good");
    expect(lastSave).not.toContain("stale");
  });

  it("does NOT prune on non-NOT_FOUND watch failures (transient permission etc.)", async () => {
    const setExpandedCalls: string[][] = [];

    mockIpcCallResult.mockImplementation(
      (
        _ch: string,
        method: string,
        args: { workspaceId: string; relPath?: string; relPaths?: string[] },
      ) => {
        if (method === "getExpanded") {
          return Promise.resolve({
            ok: true as const,
            value: { relPaths: ["locked"] },
          });
        }
        if (method === "readdir") {
          if (args.relPath === "") {
            return Promise.resolve({
              ok: true as const,
              value: [{ name: "locked", type: "dir" } as DirEntry],
            });
          }
          return Promise.resolve({ ok: true as const, value: [] });
        }
        if (method === "watch") {
          if (args.relPath === "locked") {
            return Promise.resolve({
              ok: false as const,
              kind: "fs-error",
              message: "PERMISSION_DENIED: /test/workspace/locked",
            });
          }
          return Promise.resolve({ ok: true as const, value: undefined });
        }
        if (method === "setExpanded") {
          setExpandedCalls.push(args.relPaths ?? []);
          return Promise.resolve({ ok: true as const, value: undefined });
        }
        return Promise.resolve({ ok: true as const, value: undefined });
      },
    );

    await ensureRoot(WS_ID, ROOT);

    const tree = useFilesStore.getState().trees.get(WS_ID);
    expect(tree?.expanded.has(`${ROOT}/locked`)).toBe(true);
    for (const save of setExpandedCalls) {
      expect(save).toContain("locked");
    }
  });
});

function callsOf(method: string) {
  return mockIpcCallResult.mock.calls.filter(([, m]) => m === method);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe("panel directory watches", () => {
  it("watches a collapsed directory once for multiple panels without expanding the tree", async () => {
    setupReaddir({ "": [dirEntry("collapsed", "dir")] });
    await ensureRoot(WS_ID, ROOT);
    mockIpcCallResult.mockClear();
    const args = { workspaceId: WS_ID, relPath: "collapsed", panel: true };

    const first = retainPanelDirectoryWatch(WS_ID, "collapsed");
    const second = retainPanelDirectoryWatch(WS_ID, "collapsed");
    let unwatchCallsAfterFirstRelease: ReturnType<typeof callsOf>;
    try {
      expect(await first.ready).toBe(true);
      expect(await second.ready).toBe(true);
      expect(mockIpcCallResult.mock.calls).toEqual([["fs", "watch", args]]);
      expect(useFilesStore.getState().trees.get(WS_ID)?.expanded.has(`${ROOT}/collapsed`)).toBe(
        false,
      );
    } finally {
      first.release();
      first.release();
      unwatchCallsAfterFirstRelease = callsOf("unwatch");
      second.release();
      await flush();
    }

    expect(unwatchCallsAfterFirstRelease).toEqual([]);
    expect(callsOf("unwatch")).toEqual([["fs", "unwatch", args]]);
  });
});

describe("reveal: auto-expanded ancestors are watched like a manual expand", () => {
  it("issues fs.watch for each ancestor it expands", async () => {
    setupReaddir({ "": [dirEntry("src", "dir")], src: [dirEntry("deep", "dir")], "src/deep": [] });
    await ensureRoot(WS_ID, ROOT);
    mockIpcCallResult.mockClear();

    await reveal(WS_ID, `${ROOT}/src/deep/file.ts`);

    const watched = callsOf("watch").map(([, , args]) => (args as { relPath: string }).relPath);
    expect(watched).toEqual(["src", "src/deep"]);
  });
});

describe("collapse → re-expand re-reads the folder", () => {
  it("does not show the listing from before the collapse", async () => {
    const responses: Record<string, DirEntry[]> = { "": [dirEntry("lib", "dir")], lib: [] };
    setupReaddir(responses);
    await ensureRoot(WS_ID, ROOT);
    const libAbs = `${ROOT}/lib`;

    await toggleExpand(WS_ID, libAbs);
    await toggleExpand(WS_ID, libAbs);
    responses.lib = [dirEntry("created-while-collapsed.ts")];
    await toggleExpand(WS_ID, libAbs);

    const lib = useFilesStore.getState().trees.get(WS_ID)?.nodes.get(libAbs);
    expect(lib?.children).toEqual([`${libAbs}/created-while-collapsed.ts`]);
  });
});

it("does not trust a listing that arrives after the folder is collapsed", async () => {
  const responses = { "": [dirEntry("lib", "dir")], lib: [dirEntry("new.ts")] };
  setupReaddir(responses);
  await ensureRoot(WS_ID, ROOT);
  const lib = `${ROOT}/lib`;
  const first = Promise.withResolvers<{ ok: true; value: DirEntry[] }>();
  const original = mockIpcCallResult.getMockImplementation();
  mockIpcCallResult.mockImplementation((_channel, method, args) => {
    if (method === "readdir") {
      mockIpcCallResult.mockImplementation(original);
      return first.promise;
    }
    return original(_channel, method, args);
  });

  const expanding = toggleExpand(WS_ID, lib);
  await toggleExpand(WS_ID, lib);
  first.resolve({ ok: true, value: [dirEntry("old.ts")] });
  await expanding;

  expect(useFilesStore.getState().trees.get(WS_ID)?.nodes.get(lib)?.childrenLoaded).toBe(false);
  await toggleExpand(WS_ID, lib);
  expect(useFilesStore.getState().trees.get(WS_ID)?.nodes.get(lib)?.children).toEqual([
    `${lib}/new.ts`,
  ]);
});

describe("watch/unwatch for one folder reach the agent in call order", () => {
  it("holds a re-expand's watch until the collapse's unwatch has answered", async () => {
    setupReaddir({ "": [dirEntry("lib", "dir")], lib: [] });
    await ensureRoot(WS_ID, ROOT);
    const libAbs = `${ROOT}/lib`;
    await toggleExpand(WS_ID, libAbs);
    await flush();

    let releaseUnwatch: () => void = () => {};
    const order: string[] = [];
    mockIpcCallResult.mockImplementation((_ch: string, method: string) => {
      order.push(method);
      if (method === "unwatch") {
        return new Promise((resolve) => {
          releaseUnwatch = () => resolve({ ok: true as const, value: undefined });
        });
      }
      if (method === "readdir") return Promise.resolve({ ok: true as const, value: [] });
      return Promise.resolve({ ok: true as const, value: undefined });
    });

    await toggleExpand(WS_ID, libAbs);
    const reexpand = toggleExpand(WS_ID, libAbs);
    await flush();
    expect(order.filter((m) => m === "watch" || m === "unwatch")).toEqual(["unwatch"]);

    releaseUnwatch();
    await reexpand;
    await flush();
    expect(order.filter((m) => m === "watch" || m === "unwatch")).toEqual(["unwatch", "watch"]);
  });
});

describe("fs.changed: a recreated expanded folder is re-watched and re-read", () => {
  it("re-arms the watch and replaces the pre-deletion listing", async () => {
    const responses: Record<string, DirEntry[]> = {
      "": [dirEntry("out", "dir")],
      out: [dirEntry("old.js")],
    };
    setupReaddir(responses);
    await ensureRoot(WS_ID, ROOT);
    const outAbs = `${ROOT}/out`;
    await toggleExpand(WS_ID, outAbs);
    await flush();

    responses.out = [dirEntry("new.js")];
    mockIpcCallResult.mockClear();
    handleFsChanged({ workspaceId: WS_ID, changes: [{ relPath: "out", kind: "added" }] });
    await flush();

    const watched = callsOf("watch").map(([, , args]) => (args as { relPath: string }).relPath);
    expect(watched).toContain("out");
    const out = useFilesStore.getState().trees.get(WS_ID)?.nodes.get(outAbs);
    expect(out?.children).toEqual([`${outAbs}/new.js`]);
  });
});

describe("fs.changed during a folder's first listing", () => {
  it("re-reads after the in-flight listing instead of keeping it", async () => {
    const responses: Record<string, DirEntry[]> = { "": [dirEntry("lib", "dir")], lib: [] };
    let releaseFirstLib: () => void = () => {};
    let libReads = 0;
    mockIpcCallResult.mockImplementation(
      (_ch: string, method: string, args: { workspaceId: string; relPath: string }) => {
        if (method === "getExpanded")
          return Promise.resolve({ ok: true as const, value: { relPaths: [] } });
        if (method === "readdir") {
          const snapshot = responses[args.relPath] ?? [];
          if (args.relPath === "lib" && libReads++ === 0) {
            return new Promise((resolve) => {
              releaseFirstLib = () => resolve({ ok: true as const, value: snapshot });
            });
          }
          return Promise.resolve({ ok: true as const, value: snapshot });
        }
        return Promise.resolve({ ok: true as const, value: undefined });
      },
    );
    await ensureRoot(WS_ID, ROOT);
    const libAbs = `${ROOT}/lib`;

    const expanding = toggleExpand(WS_ID, libAbs);
    await flush();
    responses.lib = [dirEntry("new.ts")];
    handleFsChanged({ workspaceId: WS_ID, changes: [{ relPath: "lib/new.ts", kind: "added" }] });
    releaseFirstLib();
    await expanding;
    await flush();

    const lib = useFilesStore.getState().trees.get(WS_ID)?.nodes.get(libAbs);
    expect(lib?.children).toEqual([`${libAbs}/new.ts`]);
  });
});

it("refresh waits for an ongoing root listing before loading expanded descendants", async () => {
  const rootEntries = [dirEntry("lib", "dir")];
  const responses = { "": rootEntries, lib: [dirEntry("old.ts")] };
  setupReaddir(responses);
  await ensureRoot(WS_ID, ROOT);
  const lib = `${ROOT}/lib`;
  await toggleExpand(WS_ID, lib);
  await flush();

  const first = Promise.withResolvers<{ ok: true; value: DirEntry[] }>();
  mockIpcCallResult.mockImplementationOnce(() => first.promise);
  const reading = loadChildren(WS_ID, ROOT);
  responses.lib = [dirEntry("new.ts")];
  let completed = false;
  const refreshing = refresh(WS_ID).then(() => {
    completed = true;
  });
  await flush();
  const completedEarly = completed;
  first.resolve({ ok: true, value: rootEntries });

  await Promise.all([reading, refreshing]);
  expect(completedEarly).toBe(false);
  expect(useFilesStore.getState().trees.get(WS_ID)?.nodes.get(lib)?.children).toEqual([
    `${lib}/new.ts`,
  ]);
});

it("discards a delayed listing when the workspace tree has been recreated", async () => {
  const state = useFilesStore.getState();
  setupReaddir({ "": [dirEntry("fresh.ts")] });
  await ensureRoot(WS_ID, ROOT);
  const old = Promise.withResolvers<{ ok: true; value: DirEntry[] }>();
  mockIpcCallResult.mockImplementationOnce(() => old.promise);
  const reading = loadChildren(WS_ID, ROOT);

  state.closeAllForWorkspace(WS_ID);
  await ensureRoot(WS_ID, ROOT);
  old.resolve({ ok: true, value: [dirEntry("stale.ts")] });
  await reading;

  expect(useFilesStore.getState().trees.get(WS_ID)?.nodes.get(ROOT)?.children).toEqual([
    `${ROOT}/fresh.ts`,
  ]);
});

it.each(["/", "C:/"])("restores and watches a child at filesystem root %s", async (root) => {
  const responses = { "": [dirEntry("lib", "dir")], lib: [] as DirEntry[] };
  setupReaddir(responses);
  mockIpcCallResult.mockImplementationOnce(async () => ({
    ok: true,
    value: { relPaths: ["/lib"] },
  }));
  await ensureRoot(WS_ID, root);
  const folder = `${root}lib`;
  const tree = () => useFilesStore.getState().trees.get(WS_ID);
  expect(tree()?.expanded.has(folder)).toBe(true);
  expect(tree()?.nodes.get(folder)?.childrenLoaded).toBe(true);
  const watched = callsOf("watch").map(([, , args]) => (args as { relPath: string }).relPath);
  expect(watched).toEqual(["", "lib"]);

  responses.lib = [dirEntry("new.ts")];
  handleFsChanged({ workspaceId: WS_ID, changes: [{ relPath: "lib/new.ts", kind: "added" }] });
  await flush();
  expect(tree()?.nodes.get(folder)?.children).toEqual([`${folder}/new.ts`]);
});

it("a folder that cannot be read when expanded says why", async () => {
  setupReaddir({ "": [dirEntry("locked", "dir")] });
  await ensureRoot(WS_ID, ROOT);
  const original = mockIpcCallResult.getMockImplementation();
  mockIpcCallResult.mockImplementation((channel, method, args) =>
    method === "readdir"
      ? Promise.resolve({ ok: false, kind: "failed", message: "PERMISSION_DENIED: locked" })
      : original(channel, method, args),
  );
  const shown: ToastInput[] = [];
  const stop = watchToasts((toast) => shown.push(toast));
  await toggleExpand(WS_ID, `${ROOT}/locked`);
  stop();
  mockIpcCallResult.mockImplementation(original);
  expect(shown.map((toast) => toast.kind)).toEqual(["error"]);
});
