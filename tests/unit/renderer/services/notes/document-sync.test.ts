import { expect, test } from "bun:test";
import { createNoteDocumentSync } from "../../../../../src/renderer/services/notes/document-sync";
import type { DocNode } from "../../../../../src/shared/notes/markdown";
import type { NoteSaveChange } from "../../../../../src/shared/notes/types";

const doc = (...lines: string[]): DocNode => ({
  type: "doc",
  content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

function sharedNote(first: DocNode) {
  const stored = { title: "Plan", doc: first, updatedAt: 1 };
  const store = {
    read: async () => ({ ...stored }),
    save: async (change: NoteSaveChange) => {
      if (change.doc && (change.seenUpdatedAt ?? 0) < stored.updatedAt)
        throw Object.assign(new Error("changed"), { kind: "conflict" });
      if (change.doc) stored.doc = change.doc;
      if (change.title !== undefined) stored.title = change.title;
      stored.updatedAt++;
      return { updatedAt: stored.updatedAt };
    },
  };
  const open = () => {
    const shown = { doc: stored.doc, title: stored.title, fromStore: [] as boolean[] };
    const sync = createNoteDocumentSync(store, stored);
    const detach = sync.attach({
      doc: () => shown.doc,
      show(next, fromStore) {
        shown.doc = next;
        shown.fromStore.push(fromStore);
      },
      reached() {},
      normalize: (next) => next,
      retitle(title) {
        shown.title = title;
      },
    });
    return { shown, sync, detach };
  };
  return { stored, open };
}

test("two tabs that edit one note keep each other's lines", async () => {
  const { stored, open } = sharedNote(doc("a", "b", "c"));
  const [one, two] = [open(), open()];
  one.shown.doc = doc("A", "b", "c");
  two.shown.doc = doc("a", "b", "C");
  await one.sync.save({ doc: one.shown.doc });
  await two.sync.save({ doc: two.shown.doc });
  expect(stored.doc).toEqual(doc("A", "b", "C"));
  expect(two.shown.doc).toEqual(doc("A", "b", "C"));
  await one.sync.changedElsewhere(stored.updatedAt);
  expect(one.shown.doc).toEqual(doc("A", "b", "C"));
  expect(one.shown.fromStore).toEqual([true]);
});

test("a tab closed before its last save still merges it into the note", async () => {
  const { stored, open } = sharedNote(doc("a"));
  const [one, two] = [open(), open()];
  one.shown.doc = doc("a", "one");
  await one.sync.save({ doc: one.shown.doc });
  const last = doc("two", "a");
  two.detach();
  await two.sync.save({ doc: last });
  expect(stored.doc).toEqual(doc("two", "a", "one"));
});

test("a change elsewhere keeps the words not saved here, and brings the title", async () => {
  const { stored, open } = sharedNote(doc("a"));
  const [one, two] = [open(), open()];
  two.shown.doc = doc("a", "typing");
  one.shown.doc = doc("first", "a");
  await one.sync.save({ title: "New plan", doc: one.shown.doc });
  await two.sync.changedElsewhere(stored.updatedAt);
  expect(two.shown).toEqual({
    doc: doc("first", "a", "typing"),
    title: "New plan",
    fromStore: [false],
  });
});
