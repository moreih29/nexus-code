import { beforeEach, describe, expect, mock, test } from "bun:test";

const realLspBridge = await import("../../../../../../src/renderer/services/editor/lsp/bridge");
const realMonacoSingleton = await import(
  "../../../../../../src/renderer/services/editor/runtime/monaco-singleton"
);

mock.module("../../../../../../src/renderer/services/editor/lsp/bridge", () => ({
  ...realLspBridge,
  ensureProvidersFor: () => {},
  notifyDidChange: () => Promise.resolve(),
  notifyDidClose: () => Promise.resolve(),
  notifyDidOpen: () => Promise.resolve(),
  notifyDidSave: () => Promise.resolve(),
}));

mock.module("../../../../../../src/renderer/services/editor/runtime/monaco-singleton", () => ({
  ...realMonacoSingleton,
  initializeMonacoSingleton: () => {},
  isMonacoReady: () => true,
  onMonacoReady: () => () => {},
  requireMonaco: () => ({
    Uri: { parse: (raw: string) => ({ toString: () => raw }) },
    editor: {
      getModel: () => null,
      createModel: (_content: string, _lang: unknown, _uri: unknown) => ({
        getValue: () => _content,
        setValue: () => {},
        getLanguageId: () => "typescript",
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

const realIpcClient = await import("../../../../../../src/renderer/ipc/client");

mock.module("../../../../../../src/renderer/ipc/client", () => ({
  ...realIpcClient,
  ipcCallResult: mock(() => Promise.resolve({ ok: true as const, value: undefined })),
  ipcListen: () => () => {},
}));

const createEntryMock = mock(
  (input: { workspaceId: string; filePath: string }, cacheUri: string) => ({
    input,
    cacheUri,
    lspUri: cacheUri,
    languageId: "typescript",
    refCount: 0,
    phase: "ready" as const,
    model: { id: cacheUri },
    loadPromise: Promise.resolve(),
    subscribers: new Set<() => void>(),
    origin: "workspace" as const,
    readOnly: false,
    disposed: false,
    originatingWorkspaceId: undefined,
  }),
);

const realModelEntry = await import("../../../../../../src/renderer/services/editor/model/entry");
const cleanupEntryMock = mock(() => {});

mock.module("../../../../../../src/renderer/services/editor/model/entry", () => ({
  ...realModelEntry,
  createEntry: createEntryMock,
  cleanupEntry: cleanupEntryMock,
  snapshot: (entry: { phase: string; model: unknown; readOnly?: boolean }) => ({
    phase: entry.phase,
    model: entry.model,
    readOnly: entry.readOnly ?? false,
  }),
}));

const realLoadExternalEntry = await import(
  "../../../../../../src/renderer/services/editor/model/load-external-entry"
);

const createExternalEntryMock = mock((input: { workspaceId: string; filePath: string }) => ({
  input: { ...input, origin: "external" as const, readOnly: true },
  cacheUri: `file://${input.filePath}`,
  lspUri: `file://${input.filePath}`,
  languageId: "python",
  refCount: 0,
  phase: "ready" as const,
  model: { id: `file://${input.filePath}` },
  loadPromise: Promise.resolve(),
  subscribers: new Set<() => void>(),
  origin: "external" as const,
  readOnly: true,
  disposed: false,
  originatingWorkspaceId: input.workspaceId,
}));

mock.module("../../../../../../src/renderer/services/editor/model/load-external-entry", () => ({
  ...realLoadExternalEntry,
  createExternalEntry: createExternalEntryMock,
}));

const { acquireModel, getModelSnapshot, releaseModel } = await import(
  "../../../../../../src/renderer/services/editor/model/cache"
);

const WS_INPUT = { workspaceId: "ws-1", filePath: "/workspace/src/a.ts" };
const EXT_INPUT = {
  workspaceId: "ws-1",
  filePath: "/external/lib/util.py",
  origin: "external" as const,
  readOnly: true,
};

beforeEach(() => {
  releaseModel(WS_INPUT);
  releaseModel(EXT_INPUT);
  createEntryMock.mockClear();
  createExternalEntryMock.mockClear();
  cleanupEntryMock.mockClear();
});

describe("acquireModel — origin branching", () => {
  test("concurrent acquires of one external file share a single load and entry", async () => {
    await Promise.all([acquireModel(EXT_INPUT), acquireModel(EXT_INPUT)]);
    expect(createExternalEntryMock).toHaveBeenCalledTimes(1);

    releaseModel(EXT_INPUT);
    expect(getModelSnapshot(EXT_INPUT)).not.toBeNull();
    releaseModel(EXT_INPUT);
    expect(getModelSnapshot(EXT_INPUT)).toBeNull();
  });

  test("external acquire/release roundtrip cleans cache for equal reacquire", async () => {
    const first = await acquireModel(EXT_INPUT);
    releaseModel(EXT_INPUT);

    expect(getModelSnapshot(EXT_INPUT)).toBeNull();
    expect(cleanupEntryMock).toHaveBeenCalledTimes(1);

    const second = await acquireModel(EXT_INPUT);

    expect(second).toEqual(first);
    expect(createExternalEntryMock).toHaveBeenCalledTimes(2);
    releaseModel(EXT_INPUT);
  });
});
