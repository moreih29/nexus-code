import { beforeEach, describe, expect, it, mock } from "bun:test";

(globalThis as Record<string, unknown>).window = {
  ipc: {
    call: () => Promise.resolve(null),
    listen: () => {},
    off: () => {},
  },
};

mock.module("../../../../../src/renderer/ipc/client", () => ({
  ipcCallResult: mock(() => Promise.resolve({ ok: true as const, value: undefined })),
  ipcListen: () => () => {},
}));

import type * as Monaco from "monaco-editor";
import { cacheUriFor } from "../../../../../src/renderer/services/editor/model/cache";
import {
  attachDirtyTracker,
  detachDirtyTracker,
  isDirty,
} from "../../../../../src/renderer/services/editor/model/dirty-tracker";
import { openOrRevealEditor } from "../../../../../src/renderer/services/editor/tabs";
import {
  openDiffTab,
  openEditorTab,
  openOrRevealCommitTab,
} from "../../../../../src/renderer/state/operations/tabs";
import { useLayoutStore } from "../../../../../src/renderer/state/stores/layout";
import { findLeaf } from "../../../../../src/renderer/state/stores/layout/helpers";
import { useTabsStore } from "../../../../../src/renderer/state/stores/tabs";

const WS = "eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee";

function makeFakeModel() {
  let altId = 1;
  const listeners: Array<() => void> = [];
  const model = {
    getAlternativeVersionId: () => altId,
    onDidChangeContent: (cb: () => void) => {
      listeners.push(cb);
      return { dispose: () => {} };
    },
  } as unknown as Monaco.editor.ITextModel;
  return {
    model,
    simulateEdit: () => {
      altId += 1;
      for (const cb of listeners) cb();
    },
  };
}

const trackedCacheUris = new Set<string>();
function resetStores() {
  for (const uri of trackedCacheUris) detachDirtyTracker(uri);
  trackedCacheUris.clear();
  useTabsStore.setState({ byWorkspace: {} });
  useLayoutStore.setState({ byWorkspace: {} });
}

function getLayout() {
  const layout = useLayoutStore.getState().byWorkspace[WS];
  if (!layout) throw new Error(`layout slice not found for ${WS}`);
  return layout;
}

function tabRecord(tabId: string) {
  return useTabsStore.getState().byWorkspace[WS]?.[tabId];
}

function markDirty(workspaceId: string, filePath: string) {
  const cacheUri = cacheUriFor(workspaceId, filePath);
  const { model, simulateEdit } = makeFakeModel();
  attachDirtyTracker({ cacheUri, model, loadedMtime: "", loadedSize: 0 });
  trackedCacheUris.add(cacheUri);
  simulateEdit();
  if (!isDirty(cacheUri)) throw new Error(`failed to mark ${cacheUri} dirty in test setup`);
}

describe("unified preview slot — dirty editor branch", () => {
  beforeEach(resetStores);

  it("promotes a dirty editor preview instead of closing it, inserting the new preview after", () => {
    useLayoutStore.getState().ensureLayout(WS);
    const groupId = getLayout().activeGroupId;

    const dirtyFilePath = "/repo/src/app.ts";
    const editor = openEditorTab(
      WS,
      { workspaceId: WS, filePath: dirtyFilePath },
      { groupId },
      true,
    );
    markDirty(WS, dirtyFilePath);

    const diff = openDiffTab(WS, "src/foo.ts", "HEAD", "WORKING", undefined, { groupId });

    expect(tabRecord(editor.id)).toMatchObject({
      type: "editor",
      isPreview: false,
    });
    expect(tabRecord(diff.id)).toMatchObject({
      type: "editor.diff",
      isPreview: true,
    });
    expect(findLeaf(getLayout().root, groupId)?.tabIds).toEqual([editor.id, diff.id]);
  });

  it("closes a clean editor preview when a diff preview opens (no dirty buffer)", () => {
    useLayoutStore.getState().ensureLayout(WS);
    const groupId = getLayout().activeGroupId;

    const editor = openEditorTab(
      WS,
      { workspaceId: WS, filePath: "/repo/src/app.ts" },
      { groupId },
      true,
    );

    const diff = openDiffTab(WS, "src/foo.ts", "HEAD", "WORKING", undefined, { groupId });

    expect(tabRecord(editor.id)).toBeUndefined();
    expect(findLeaf(getLayout().root, groupId)?.tabIds).toEqual([diff.id]);
  });

  it.each([
    ["a file", () => openOrRevealEditor({ workspaceId: WS, filePath: "/repo/src/new.ts" }).tabId],
    ["a diff", () => openDiffTab(WS, "src/new.ts", "HEAD", "WORKING").id],
    ["a commit", () => openOrRevealCommitTab(WS, "b".repeat(40)).tabId],
  ] as const)("keeps a split whose only tab is the preview %s replaces", (name, open) => {
    useLayoutStore.getState().ensureLayout(WS);
    const left = getLayout().activeGroupId;
    openEditorTab(WS, { workspaceId: WS, filePath: "/repo/src/stays.ts" }, { groupId: left });
    const right = useLayoutStore.getState().splitGroup(WS, left, "horizontal", "after");
    const preview =
      name === "a file"
        ? openDiffTab(WS, "src/old.ts", "HEAD", "WORKING").id
        : openEditorTab(WS, { workspaceId: WS, filePath: "/repo/src/old.ts" }, {}, true).id;

    const opened = open();

    expect(tabRecord(preview)).toBeUndefined();
    expect(getLayout().activeGroupId).toBe(right);
    expect(findLeaf(getLayout().root, right)).toMatchObject({
      tabIds: [opened],
      activeTabId: opened,
    });
  });

  it("puts a tab in the active group when the group it was meant for is gone", () => {
    useLayoutStore.getState().ensureLayout(WS);
    const groupId = getLayout().activeGroupId;

    const tab = openEditorTab(
      WS,
      { workspaceId: WS, filePath: "/repo/src/app.ts" },
      { groupId: "closed-group" },
    );

    expect(findLeaf(getLayout().root, groupId)?.tabIds).toEqual([tab.id]);
  });
});
