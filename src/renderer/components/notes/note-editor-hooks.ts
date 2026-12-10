import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { hasBlocksAt, insertionIndex, isEmptyDoc } from "../../../shared/notes/insert";
import type { DocNode } from "../../../shared/notes/markdown";
import type { TranscriptLine } from "../../../shared/notes/transcript";
import { hasImage, imageBlock } from "../../../shared/notes/types";
import { imageExt, notesApi } from "../../services/notes/api";
import { transcriptKey, useTranscriptsStore } from "../../services/notes/transcripts";
import { workspaceLinkPath } from "../../services/notes/workspace-links";
import { type FileDragPayload, MIME_FILE } from "../../types/workbench-dnd";
import { showToast } from "../ui/toast";
import { syncSpeakerNames } from "./editor/speaker-sync";
import {
  insertTranscriptTask,
  type TranscriptTask,
  transcriptTaskAt,
} from "./editor/transcript-task";
import type { TranscriptQuote } from "./transcript-panel-types";

export function useNoteAssets({
  workspaceId,
  noteId,
  editorRef,
  rootPath,
}: {
  workspaceId: string;
  noteId: string;
  editorRef: RefObject<Editor | null>;
  rootPath: string;
}) {
  const { t } = useTranslation("notes");
  const insertAssets = useCallback(
    async (
      at: number | null,
      files: { paths: string[]; images: File[]; imagePaths?: string[] },
    ) => {
      const editor = editorRef.current;
      if (!editor) return;
      try {
        const nodes: DocNode[] = [];
        for (const image of files.images) {
          const asset = await notesApi.addImage(
            workspaceId,
            noteId,
            image,
            image.name || undefined,
          );
          nodes.push(imageBlock(asset));
        }
        if (files.imagePaths?.length) {
          for (const asset of await notesApi.addFiles(workspaceId, noteId, files.imagePaths)) {
            nodes.push(imageBlock(asset));
          }
        }
        if (files.paths.length) {
          for (const asset of await notesApi.addFiles(workspaceId, noteId, files.paths)) {
            nodes.push({
              type: "noteFile",
              attrs: { src: asset.src, name: asset.name, size: asset.size },
            });
          }
        }
        if (!nodes.length) return;
        const chain = editor.chain().focus();
        (at === null ? chain.insertContent(nodes) : chain.insertContentAt(at, nodes)).run();
      } catch (e) {
        showToast({
          kind: "error",
          message: t("editor.addFailed", { message: e instanceof Error ? e.message : String(e) }),
        });
      }
    },
    [workspaceId, noteId, t, editorRef],
  );

  const rootRef = useRef("");
  rootRef.current = rootPath;
  const dropFiles = useRef((_at: number | null, _dt: DataTransfer): boolean => false);
  dropFiles.current = (at, dt) => {
    const editor = editorRef.current;
    if (!editor) return false;
    const place = at === null ? editor.state.doc.content.size : blockEnd(editor, at);
    const raw = dt.getData(MIME_FILE);
    if (raw) {
      let payload: FileDragPayload;
      try {
        payload = JSON.parse(raw) as FileDragPayload;
      } catch {
        return false;
      }
      const root = rootRef.current;
      const links = payload.filePaths.map((p) => {
        const rel = root ? workspaceLinkPath(p, root) : p;
        return {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: rel,
              marks: [{ type: "link", attrs: { href: `workspace:${rel}` } }],
            },
          ],
        };
      });
      editor.chain().focus().insertContentAt(place, links).run();
      return true;
    }
    const files = Array.from(dt.files ?? []);
    if (!files.length) return false;
    const images = files.filter((f) => imageExt(f.type));
    const paths = files
      .filter((f) => !imageExt(f.type))
      .map((f) => window.files.getPathForFile(f))
      .filter(Boolean);
    void insertAssets(place, { paths, images });
    return true;
  };
  return { insertAssets, dropFiles };
}

export function useNoteDocumentEvents(editorRef: RefObject<Editor | null>, noteId: string) {
  const { t } = useTranslation("notes");
  useEffect(() => {
    return notesApi.onPhotoAdded((event) => {
      const e = editorRef.current;
      if (event.noteId !== noteId || !e || e.isDestroyed) return;
      if (!hasImage(e.getJSON() as DocNode, event.src)) {
        e.chain()
          .insertContentAt(e.state.doc.content.size, imageBlock(event), {
            updateSelection: false,
          })
          .run();
      }
      showToast({ kind: "info", message: t("editor.photoAdded") });
    });
  }, [noteId, t, editorRef]);

  useEffect(() => {
    return notesApi.onBlocksAdded((event) => {
      if (event.updatedAt !== undefined) return;
      const e = editorRef.current;
      if (event.noteId !== noteId || !e || e.isDestroyed) return;
      const blocks = event.blocks as unknown as DocNode[];
      const doc = e.getJSON() as DocNode;
      const origin = blocks[0]?.attrs?.nexusOrigin;
      if (origin && doc.content?.some((block) => block.attrs?.nexusOrigin === origin)) return;
      const chain = e.chain();
      if (origin) chain.setMeta("preventAutolink", true);
      if (isEmptyDoc(doc) && event.under === undefined) {
        chain
          .insertContentAt({ from: 0, to: e.state.doc.content.size }, blocks, {
            updateSelection: false,
          })
          .run();
        return;
      }
      const index = insertionIndex(doc, event.under) ?? e.state.doc.childCount;
      if (hasBlocksAt(doc, index, blocks)) return;
      let pos = 0;
      for (let i = 0; i < index; i++) pos += e.state.doc.child(i).nodeSize;
      chain.insertContentAt(pos, blocks, { updateSelection: false }).run();
    });
  }, [noteId, editorRef]);

  useEffect(() => {
    return notesApi.onBlocksRemoved((event) => {
      const e = editorRef.current;
      if (event.noteId !== noteId || !e || e.isDestroyed) return;
      const ranges: Array<{ from: number; to: number }> = [];
      e.state.doc.forEach((block, from) => {
        if (block.attrs.nexusOrigin === event.origin) {
          ranges.push({ from, to: from + block.nodeSize });
        }
      });
      if (!ranges.length) return;
      const tr = e.state.tr;
      for (const { from, to } of ranges.reverse()) tr.delete(from, to);
      e.view.dispatch(tr);
    });
  }, [noteId, editorRef]);
}

function blockEnd(editor: Editor, at: number): number {
  const $pos = editor.state.doc.resolve(Math.min(at, editor.state.doc.content.size));
  return $pos.depth === 0 ? $pos.pos : $pos.after(1);
}

export function useSpeakerNameSync(
  editorRef: RefObject<Editor | null>,
  workspaceId: string,
  noteId: string,
) {
  const { t } = useTranslation("notes");
  const label = useRef(t);
  label.current = t;
  useEffect(() => {
    const key = transcriptKey(workspaceId, noteId);
    let seen = useTranscriptsStore.getState().byNote[key]?.recordings;
    return useTranscriptsStore.subscribe((state) => {
      const now = state.byNote[key]?.recordings;
      const was = seen;
      seen = now;
      if (!now || !was || now === was) return;
      const e = editorRef.current;
      if (!e || e.isDestroyed || !e.isEditable) return;
      const before = new Map(was.map((r) => [r.id, r]));
      const tr = e.state.tr;
      let changed = false;
      for (const after of now) {
        const old = before.get(after.id);
        if (!old || old.speakers === after.speakers) continue;
        const unnamed = (voice: string) =>
          label.current("transcript.speaker", { label: after.speakerNumbers?.[voice] ?? voice });
        if (syncSpeakerNames(tr.doc, tr, { before: old, after, label: unnamed })) changed = true;
      }
      if (!changed) return;
      tr.setMeta("addToHistory", false);
      tr.setMeta("preventAutolink", true);
      e.view.dispatch(tr);
    });
  }, [editorRef, workspaceId, noteId]);
}

export function useTranscriptInserts(editor: Editor | null) {
  const { t } = useTranslation("notes");
  const quote = useCallback(
    (q: TranscriptQuote) => {
      if (!editor) return;
      editor
        .chain()
        .focus()
        .insertContent([
          {
            type: "blockquote",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", marks: [{ type: "bold" }], text: q.speaker },
                  { type: "text", text: ` (${q.time}) ${q.text}` },
                ],
              },
            ],
          },
          { type: "paragraph" },
        ])
        .run();
    },
    [editor],
  );
  const addTask = useCallback(
    (task: TranscriptTask) => {
      if (editor && !editor.isDestroyed) insertTranscriptTask(editor, task);
    },
    [editor],
  );
  const showTask = useCallback(
    (recordingId: string, line: TranscriptLine) => {
      if (!editor || editor.isDestroyed) return;
      const at = transcriptTaskAt(editor.state.doc, recordingId, line);
      if (at === undefined) {
        showToast({ kind: "info", message: t("transcript.taskMissing") });
        return;
      }
      editor.chain().setTextSelection(at).scrollIntoView().focus().run();
    },
    [editor, t],
  );
  return { quote, addTask, showTask };
}
