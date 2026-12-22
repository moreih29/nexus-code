import { expect, test } from "bun:test";
import type * as Monaco from "monaco-editor";
import { cacheUriFor } from "../../../../../../src/renderer/services/editor/model/cache";
import {
  attachDirtyTracker,
  detachDirtyTracker,
  getDirtyEntry,
  isDirty,
  markSaved,
} from "../../../../../../src/renderer/services/editor/model/dirty-tracker";
import {
  dropDiscardedBuffers,
  forgetBuffer,
  keepBuffer,
  keptBuffers,
  rememberDiscardedBuffers,
} from "../../../../../../src/renderer/services/editor/model/kept-buffers";
import type { ModelEntry } from "../../../../../../src/renderer/services/editor/model/types";
import { createKeptWork } from "../../../../../../src/renderer/services/kept-work";
import { memoryKeptStorage } from "../../../../../helpers/kept-storage";
import { useMemoryLocalStorage } from "../../../../../helpers/memory-local-storage";

const cacheUri = cacheUriFor("workspace", "/repo/a.txt");

function open(disk: string, mtime: string) {
  let value = disk;
  let version = 1;
  const eols: number[] = [];
  const listeners: (() => void)[] = [];
  const write = (text: string) => {
    value = text;
    version++;
    for (const listener of listeners) listener();
  };
  const model = {
    getValue: () => value,
    getAlternativeVersionId: () => version,
    getFullModelRange: () => null,
    setEOL: (eol: number) => eols.push(eol),
    pushEditOperations: (_before: unknown, [edit]: { text: string }[]) => write(edit?.text ?? ""),
    onDidChangeContent(listener: () => void) {
      listeners.push(listener);
      return { dispose() {} };
    },
    isDisposed: () => false,
  } as unknown as Monaco.editor.ITextModel;
  const entry = { cacheUri, readOnly: false, encoding: "utf8", input: {} } as ModelEntry;
  attachDirtyTracker({ cacheUri, model, loadedMtime: mtime, loadedSize: disk.length });
  return { model, entry, write, eols };
}

test("unsaved text comes back, and says when the file changed meanwhile", async () => {
  const { stored, storage } = memoryKeptStorage();
  const first = createKeptWork(storage);
  const before = open("disk", "T1");
  keepBuffer(before.entry, before.model, first);
  before.write("typed");
  await first.flush();
  expect(stored.size).toBe(1);
  detachDirtyTracker(cacheUri);

  const second = createKeptWork(storage);
  await second.load();
  expect(keptBuffers(second)).toEqual([
    { cacheUri, workspaceId: "workspace", absolutePath: "/repo/a.txt" },
  ]);
  const same = open("disk", "T1");
  keepBuffer(same.entry, same.model, second);
  expect(same.model.getValue()).toBe("typed");
  expect(isDirty(cacheUri)).toBe(true);
  expect(same.entry.diskDiverged).toBeUndefined();
  detachDirtyTracker(cacheUri);

  const changed = open("newer disk", "T2");
  keepBuffer(changed.entry, changed.model, second);
  expect(changed.model.getValue()).toBe("typed");
  expect(changed.entry.diskDiverged).toEqual({ mtime: "T2", size: 10 });
  expect(getDirtyEntry(cacheUri)?.loadedMtime).toBe("T1");

  markSaved({
    cacheUri,
    model: changed.model,
    savedAlternativeVersionId: changed.model.getAlternativeVersionId(),
    loadedMtime: "T3",
    loadedSize: 5,
  });
  await second.flush();
  expect(stored.size).toBe(0);
  detachDirtyTracker(cacheUri);
  forgetBuffer(cacheUri, second);
});

test("unsaved text comes back with its own line endings", async () => {
  const { storage } = memoryKeptStorage();
  const restored = async (text: string) => {
    const first = createKeptWork(storage);
    const before = open("disk", "T1");
    keepBuffer(before.entry, before.model, first);
    before.write(text);
    await first.flush();
    detachDirtyTracker(cacheUri);
    const second = createKeptWork(storage);
    await second.load();
    const after = open("", "");
    keepBuffer(after.entry, after.model, second);
    detachDirtyTracker(cacheUri);
    return after.eols;
  };
  expect(await restored("a\nb")).toEqual([0]);
  expect(await restored("a\r\nb")).toEqual([1]);
  expect(await restored("one line")).toEqual([]);
});

test("text the user chose to discard when quitting does not come back", async () => {
  const { kept, restore } = useMemoryLocalStorage();
  try {
    const { storage } = memoryKeptStorage();
    const first = createKeptWork(storage);
    const file = open("disk", "T1");
    keepBuffer(file.entry, file.model, first);
    file.write("typed");
    await first.flush();
    rememberDiscardedBuffers();
    detachDirtyTracker(cacheUri);

    const second = createKeptWork(storage);
    await second.load();
    dropDiscardedBuffers(second);
    expect(keptBuffers(second)).toEqual([]);
    expect(kept.size).toBe(0);
  } finally {
    restore();
  }
});
