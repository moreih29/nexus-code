import type { DocNode } from "../../../shared/notes/markdown";
import { voiceWords } from "../../../shared/remote/chat-terms";
import { ipcCallResult } from "../../ipc/client";
import { notesApi } from "./api";
import { type Active, live } from "./recorder-state";

function prose(node: DocNode): string {
  if (
    node.attrs?.nexusOrigin ||
    node.attrs?.nexusLink ||
    node.marks?.some((m) => m.type === "code" || m.type === "link")
  )
    return "";
  if (node.type === "text") return node.text ?? "";
  if (
    ![
      "doc",
      "heading",
      "paragraph",
      "orderedList",
      "bulletList",
      "listItem",
      "taskList",
      "taskItem",
    ].includes(node.type)
  )
    return "";
  return node.content?.map(prose).join(node.type === "paragraph" ? "" : "\n") ?? "";
}

export async function prepareNoteHints(active: Active, includeMemo: boolean) {
  try {
    const note = await notesApi.read(active.workspaceId, active.noteId);
    if (live.active !== active) return;
    const source = includeMemo ? `${note.title}\n${prose(note.doc)}` : note.title;
    const words = [...new Set(voiceWords(source.slice(0, 8192)))].slice(0, 60);
    if (!words.length) return;
    active.hints = words.slice(0, 12);
    const result = await ipcCallResult("remote", "voiceHints", words);
    if (result.ok && live.active === active) active.hints = result.value;
  } catch {}
}
