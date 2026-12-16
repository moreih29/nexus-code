import { beforeEach, describe, expect, mock, test } from "bun:test";

const realLspBridge = await import("../../../../../../src/renderer/services/editor/lsp/bridge");

mock.module("../../../../../../src/renderer/services/editor/lsp/bridge", () => ({
  ...realLspBridge,
  ensureProvidersFor: () => {},
  notifyDidChange: () => Promise.resolve(),
  notifyDidClose: () => Promise.resolve(),
  notifyDidOpen: () => Promise.resolve(),
  notifyDidSave: () => Promise.resolve(),
}));

const realMonacoSingleton = await import(
  "../../../../../../src/renderer/services/editor/runtime/monaco-singleton"
);

mock.module("../../../../../../src/renderer/services/editor/runtime/monaco-singleton", () => ({
  ...realMonacoSingleton,
  initializeMonacoSingleton: () => {},
  isMonacoReady: () => true,
  onMonacoReady: () => () => {},
  requireMonaco: () => ({
    Uri: { parse: (raw: string) => ({ toString: () => raw }) },
    editor: {
      getModel: () => null,
      createModel: (content: string, _lang: unknown, _uri: unknown) => ({
        getValue: () => content,
        setValue: () => {},
        getLanguageId: () => "typescript",
        isDisposed: () => false,
        dispose: () => {},
      }),
    },
  }),
}));

(globalThis as Record<string, unknown>).window = {
  ipc: {
    call: () => Promise.resolve(null),
    listen: () => {},
    off: () => {},
  },
};

const ipcCallMock = mock((_ch: unknown, _method: unknown, _args: unknown) =>
  Promise.resolve({
    ok: true as const,
    value: {
      content: "# stub\n",
      encoding: "utf8",
      sizeBytes: 8,
      isBinary: false,
      mtime: new Date().toISOString(),
    },
  }),
);

mock.module("../../../../../../src/renderer/ipc/client", () => ({
  ipcCallResult: ipcCallMock,
  ipcListen: () => () => {},
  canUseIpcBridge: () => false,
}));

const cleanupEntryMock = mock((entry: { disposed: boolean }) => {
  entry.disposed = true;
});

const realModelEntry = await import("../../../../../../src/renderer/services/editor/model/entry");

function makeStubEntry(
  input: { workspaceId: string; filePath: string; origin?: string; readOnly?: boolean },
  cacheUri: string,
) {
  return {
    input,
    cacheUri,
    lspUri: cacheUri,
    languageId: "typescript",
    refCount: 0,
    phase: "ready" as const,
    model: null,
    loadPromise: Promise.resolve(),
    subscribers: new Set<() => void>(),
    origin: (input.origin ?? "workspace") as "workspace" | "external" | "untitled",
    readOnly: input.readOnly ?? false,
    disposed: false,
    originatingWorkspaceId: input.origin === "external" ? input.workspaceId : undefined,
  };
}

mock.module("../../../../../../src/renderer/services/editor/model/entry", () => ({
  ...realModelEntry,
  cleanupEntry: cleanupEntryMock,
  createEntry: (input: { workspaceId: string; filePath: string }, cacheUri: string) =>
    makeStubEntry(
      input as { workspaceId: string; filePath: string; origin?: string; readOnly?: boolean },
      cacheUri,
    ),
  createUntitledEntry: (input: { workspaceId: string; filePath: string }, cacheUri: string) =>
    makeStubEntry(
      {
        ...(input as { workspaceId: string; filePath: string; origin?: string }),
        origin: "untitled",
      },
      cacheUri,
    ),
}));

const { acquireModel, forceDisposeExternalsForWorkspace, getModelSnapshot, releaseModel } =
  await import("../../../../../../src/renderer/services/editor/model/cache");

const WS_A = "ws-aaa";
const WS_B = "ws-bbb";

function extInputA(filePath: string) {
  return { workspaceId: WS_A, filePath, origin: "external" as const, readOnly: true };
}
function extInputB(filePath: string) {
  return { workspaceId: WS_B, filePath, origin: "external" as const, readOnly: true };
}
function wsInputA(filePath: string) {
  return { workspaceId: WS_A, filePath };
}
function untitledInputA(name: string) {
  return { workspaceId: WS_A, filePath: name, origin: "untitled" as const };
}
function untitledInputB(name: string) {
  return { workspaceId: WS_B, filePath: name, origin: "untitled" as const };
}

beforeEach(() => {
  cleanupEntryMock.mockClear();
  ipcCallMock.mockClear();
});

describe("forceDisposeExternalsForWorkspace", () => {
  test("closing during a read invalidates all callers and reopening starts a new read", async () => {
    const input = extInputA("/ext/reopen.py");
    const first = acquireModel(input);
    const second = acquireModel(input);
    forceDisposeExternalsForWorkspace(WS_A);
    const reopened = acquireModel(input);

    const results = await Promise.allSettled([first, second, reopened]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "fulfilled"]);
    expect(ipcCallMock).toHaveBeenCalledTimes(2);
    expect(getModelSnapshot(input)).not.toBeNull();
    releaseModel(input);
    expect(getModelSnapshot(input)).toBeNull();
  });

  test("disposes external entries for the closed workspace", async () => {
    const a1 = extInputA("/ext/wsc-cleanup-a1.py");
    const a2 = extInputA("/ext/wsc-cleanup-a2.py");

    await acquireModel(a1);
    await acquireModel(a2);

    forceDisposeExternalsForWorkspace(WS_A);

    expect(getModelSnapshot(a1)).toBeNull();
    expect(getModelSnapshot(a2)).toBeNull();
    expect(cleanupEntryMock).toHaveBeenCalledTimes(2);
  });

  test("leaves external entries from other workspaces intact", async () => {
    const b1 = extInputB("/ext/wsc-cleanup-b1.ts");

    await acquireModel(b1);

    forceDisposeExternalsForWorkspace(WS_A);

    expect(getModelSnapshot(b1)).not.toBeNull();
    expect(cleanupEntryMock).not.toHaveBeenCalled();
    releaseModel(b1);
  });

  test("leaves workspace-origin entries from the same workspace untouched", async () => {
    const ws1 = wsInputA("/wsc-cleanup-ws1/src/index.ts");

    await acquireModel(ws1);

    forceDisposeExternalsForWorkspace(WS_A);

    expect(getModelSnapshot(ws1)).not.toBeNull();
    expect(cleanupEntryMock).not.toHaveBeenCalled();
    releaseModel(ws1);
  });

  test("disposes untitled entries for the closed workspace", async () => {
    const u1 = untitledInputA("Untitled-1");
    const u2 = untitledInputA("Untitled-2");

    await acquireModel(u1);
    await acquireModel(u2);

    forceDisposeExternalsForWorkspace(WS_A);

    expect(getModelSnapshot(u1)).toBeNull();
    expect(getModelSnapshot(u2)).toBeNull();
    expect(cleanupEntryMock).toHaveBeenCalledTimes(2);
  });

  test("disposes untitled entries regardless of dirty state", async () => {
    const u1 = untitledInputA("Untitled-dirty");

    await acquireModel(u1);

    forceDisposeExternalsForWorkspace(WS_A);

    expect(getModelSnapshot(u1)).toBeNull();
    expect(cleanupEntryMock).toHaveBeenCalledTimes(1);
  });

  test("leaves untitled entries from other workspaces intact", async () => {
    const u1 = untitledInputB("Untitled-1");

    await acquireModel(u1);

    forceDisposeExternalsForWorkspace(WS_A);

    expect(getModelSnapshot(u1)).not.toBeNull();
    expect(cleanupEntryMock).not.toHaveBeenCalled();
    releaseModel(u1);
  });
});
