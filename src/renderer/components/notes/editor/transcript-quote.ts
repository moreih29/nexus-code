import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { DocNode } from "../../../../shared/notes/markdown";
import { quoteOrigin } from "../../../../shared/notes/summary";
import { insertTranscriptTask, type TranscriptTask } from "./transcript-task";

export function transcriptQuote(line: TranscriptTask): DocNode {
  return {
    type: "blockquote",
    attrs: {
      nexusOrigin: quoteOrigin(line.recordingId),
      nexusSpeaker: line.speaker.trim() || null,
      nexusVoice: line.voice,
      nexusAt: line.at,
    },
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: line.text.replace(/\s+/g, " ").trim() }],
      },
    ],
  };
}

export function insertTranscriptQuote(editor: Editor, line: TranscriptTask, at?: number): boolean {
  if (!editor.isEditable || !line.text.trim()) return false;
  const { doc, selection, schema, tr } = editor.state;
  const quote = schema.nodeFromJSON(transcriptQuote(line));
  const $at = doc.resolve(Math.min(at ?? selection.from, doc.content.size));
  const block = $at.depth >= 1 ? $at.node(1) : undefined;
  let pos: number;
  if (block?.type.name === "paragraph" && block.content.size === 0) {
    pos = $at.before(1);
    tr.replaceWith(pos, $at.after(1), quote);
  } else {
    pos = $at.depth === 0 ? $at.pos : $at.after(1);
    tr.insert(pos, quote);
  }
  const after = pos + quote.nodeSize;
  if (tr.doc.resolve(after).nodeAfter?.type.name !== "paragraph") {
    tr.insert(after, schema.nodes.paragraph.create());
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(after + 1)));
  tr.setMeta("preventAutolink", true);
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

export function insertTranscriptLine(editor: Editor, line: TranscriptTask, at?: number): boolean {
  const $at = editor.state.doc.resolve(
    Math.min(at ?? editor.state.selection.from, editor.state.doc.content.size),
  );
  for (let depth = $at.depth; depth > 0; depth--) {
    const name = $at.node(depth).type.name;
    if (name === "taskItem" || name === "taskList") return insertTranscriptTask(editor, line, at);
  }
  return insertTranscriptQuote(editor, line, at);
}
