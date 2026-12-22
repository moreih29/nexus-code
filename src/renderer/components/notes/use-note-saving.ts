import type { Editor } from "@tiptap/react";
import { type RefObject, useEffect, useMemo, useState } from "react";
import type { DocNode } from "../../../shared/notes/markdown";
import { sharedEnds } from "../../../shared/notes/merge";
import type { NoteContent } from "../../../shared/notes/types";
import { notesApi } from "../../services/notes/api";
import { createNoteDocumentRevision } from "../../services/notes/document-inbox";
import { createNoteDocumentSync } from "../../services/notes/document-sync";
import {
  createNoteAutoSave,
  type NoteSaveState,
  registerNoteSave,
} from "../../services/notes/save";

export const NOTE_FROM_STORE = "noteFromStore";

export function showDocument(editor: Editor, doc: DocNode, stored: boolean): void {
  const { state, schema, view } = editor;
  const next = schema.nodeFromJSON(doc);
  const { start, end } = sharedEnds(state.doc.children, next.children, (a, b) => a.eq(b));
  const sizeOf = (nodes: readonly { nodeSize: number }[]) =>
    nodes.reduce((size, node) => size + node.nodeSize, 0);
  const from = sizeOf(state.doc.children.slice(0, start));
  const to = state.doc.content.size - sizeOf(state.doc.children.slice(state.doc.childCount - end));
  const tr = state.tr.replaceWith(from, to, next.children.slice(start, next.childCount - end));
  if (!tr.docChanged) return;
  tr.setMeta("addToHistory", false);
  tr.setMeta("preventAutolink", true);
  if (stored) tr.setMeta(NOTE_FROM_STORE, true);
  view.dispatch(tr);
}

export function useNoteSaving(workspaceId: string, note: NoteContent, locationKey?: string) {
  const [saveState, setSaveState] = useState<NoteSaveState>("saved");
  const [documentBase] = useState(() => createNoteDocumentRevision(note.updatedAt));
  const noteId = note.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a loaded note keeps its first content
  const { sync, autoSave } = useMemo(() => {
    const sync = createNoteDocumentSync(
      {
        read: () => notesApi.read(workspaceId, noteId),
        save: (change) => notesApi.save(workspaceId, noteId, change),
      },
      note,
    );
    return { sync, autoSave: createNoteAutoSave(sync.save, setSaveState) };
  }, [workspaceId, noteId]);

  useEffect(() => {
    const unregister = registerNoteSave(autoSave.flush);
    return () => autoSave.leave(unregister);
  }, [autoSave]);

  useEffect(
    () =>
      notesApi.onChanged((event) => {
        if (event.updatedAt === undefined || event.noteId !== noteId) return;
        if (event.locationKey !== locationKey) return;
        void sync.changedElsewhere(event.updatedAt).catch(() => {});
      }),
    [sync, noteId, locationKey],
  );

  return { saveState, documentBase, sync, ...autoSave };
}

export function useNoteSync(
  { sync, documentBase, dropDoc, titlePending }: ReturnType<typeof useNoteSaving>,
  editor: Editor | null,
  retitle: RefObject<(title: string) => void>,
): void {
  useEffect(() => {
    if (!editor) return;
    sync.startFrom(editor.getJSON() as DocNode);
    return sync.attach({
      doc: () => editor.getJSON() as DocNode,
      normalize: (doc) => editor.schema.nodeFromJSON(doc).toJSON() as DocNode,
      show(doc, stored) {
        if (stored) dropDoc();
        showDocument(editor, doc, stored);
      },
      reached: (updatedAt) => documentBase.apply(updatedAt, () => true),
      retitle: (title) => {
        if (!titlePending()) retitle.current(title);
      },
    });
  }, [sync, documentBase, dropDoc, titlePending, editor, retitle]);
}
