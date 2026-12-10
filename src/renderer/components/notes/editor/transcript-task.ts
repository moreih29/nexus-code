import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { z } from "zod";
import type { DocNode } from "../../../../shared/notes/markdown";
import { summaryOrigin } from "../../../../shared/notes/summary";
import { RECORDING_ID_RE, type TranscriptLine } from "../../../../shared/notes/transcript";
import { cutText } from "../../../../shared/util/cut-text";

export const MIME_TRANSCRIPT_LINE = "application/x-nexus-transcript-line";
const MAX_TASK_CHARS = 500;

const TranscriptTaskSchema = z.object({
  recordingId: z.string().regex(RECORDING_ID_RE),
  voice: z.string().min(1).max(64),
  speaker: z.string().max(80),
  at: z.number().int().nonnegative(),
  text: z.string().min(1),
});
export type TranscriptTask = z.infer<typeof TranscriptTaskSchema>;

export function writeTranscriptTask(data: DataTransfer, task: TranscriptTask): void {
  data.effectAllowed = "copy";
  data.setData(MIME_TRANSCRIPT_LINE, JSON.stringify(task));
  data.setData("text/plain", task.text);
}

export function readTranscriptTask(data: DataTransfer | null): TranscriptTask | null {
  const raw = data?.getData(MIME_TRANSCRIPT_LINE);
  if (!raw) return null;
  try {
    return TranscriptTaskSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function transcriptTaskItem(task: TranscriptTask): DocNode {
  return {
    type: "taskItem",
    attrs: {
      checked: false,
      nexusOrigin: summaryOrigin(task.recordingId),
      nexusSpeaker: task.speaker.trim() || null,
      nexusVoice: task.voice,
      nexusAt: task.at,
    },
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: cutText(task.text.replace(/\s+/g, " ").trim(), MAX_TASK_CHARS) },
        ],
      },
    ],
  };
}

export function insertTranscriptTask(editor: Editor, task: TranscriptTask, at?: number): boolean {
  if (!editor.isEditable || !task.text.trim()) return false;
  const { doc, selection, schema, tr } = editor.state;
  const item = schema.nodeFromJSON(transcriptTaskItem(task));
  const $at = doc.resolve(Math.min(at ?? selection.from, doc.content.size));
  let end: number;
  const owner = Array.from({ length: $at.depth }, (_, i) => $at.depth - i).find(
    (depth) => $at.node(depth).type.name === "taskItem",
  );
  if (owner !== undefined) {
    tr.insert($at.after(owner), item);
    end = $at.after(owner) + item.nodeSize;
  } else {
    const list = schema.nodes.taskList.create(null, item);
    const block = $at.depth >= 1 ? $at.node(1) : undefined;
    const pos = $at.depth === 0 ? $at.pos : $at.after(1);
    const previous = doc.resolve(pos).nodeBefore;
    if (block?.type.name === "paragraph" && block.content.size === 0) {
      tr.replaceWith($at.before(1), $at.after(1), list);
      end = $at.before(1) + list.nodeSize - 1;
    } else if (previous?.type.name === "taskList") {
      tr.insert(pos - 1, item);
      end = pos - 1 + item.nodeSize;
    } else {
      tr.insert(pos, list);
      end = pos + list.nodeSize - 1;
    }
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(0, end - 2)), -1));
  tr.setMeta("preventAutolink", true);
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

export function transcriptTaskAt(
  doc: ProseMirrorNode,
  recordingId: string,
  line: Pick<TranscriptLine, "startMs" | "endMs">,
): number | undefined {
  const origin = summaryOrigin(recordingId);
  let found: number | undefined;
  doc.descendants((node, pos, parent) => {
    if (found !== undefined) return false;
    if (node.type.name !== "taskItem") return;
    const at = node.attrs.nexusAt;
    const mine =
      node.attrs.nexusOrigin === origin ||
      (parent?.type.name === "taskList" && parent.attrs.nexusOrigin === origin);
    if (mine && typeof at === "number" && at >= Math.round(line.startMs) && at <= line.endMs) {
      found = pos + 1 + (node.firstChild?.nodeSize ?? 2) - 1;
      return false;
    }
  });
  return found;
}
