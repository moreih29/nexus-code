import { expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import { TaskList } from "@tiptap/extension-list";
import StarterKit from "@tiptap/starter-kit";
import {
  NoteSummaryAttributes,
  NoteTaskItem,
} from "../../../../../src/renderer/components/notes/editor/extensions";
import { syncSpeakerNames } from "../../../../../src/renderer/components/notes/editor/speaker-sync";
import { insertTranscriptLine } from "../../../../../src/renderer/components/notes/editor/transcript-quote";
import type { TranscriptTask } from "../../../../../src/renderer/components/notes/editor/transcript-task";
import { type DocNode, docToMarkdown } from "../../../../../src/shared/notes/markdown";

const id = "r1234567abcd";
const line: TranscriptTask = {
  recordingId: id,
  voice: "1",
  speaker: "화자 1",
  at: 1000,
  text: "화자 1 말대로 배포는\n금요일에",
};
const paragraph = (text: string): DocNode => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

function editorWith(content: DocNode[]) {
  return new Editor({
    element: null,
    extensions: [StarterKit, TaskList, NoteTaskItem, NoteSummaryAttributes],
    content: { type: "doc", content },
  });
}

test("a line dropped on a paragraph becomes a quote with its speaker and time", () => {
  const editor = editorWith([paragraph("첫 문단"), paragraph("둘째 문단")]);
  expect(insertTranscriptLine(editor, line, 2)).toBe(true);
  const doc = editor.getJSON() as DocNode;
  expect(doc.content?.map((block) => block.type)).toEqual(["paragraph", "blockquote", "paragraph"]);
  expect(doc.content?.[1]?.attrs).toMatchObject({
    nexusOrigin: `quote:${id}`,
    nexusSpeaker: "화자 1",
    nexusVoice: "1",
    nexusAt: 1000,
  });
  expect(docToMarkdown(doc)).toContain("> 화자 1 말대로 배포는 금요일에 — 화자 1 0:01");
  editor.destroy();
});

test("a line dropped at the end gets a paragraph to keep writing in", () => {
  const editor = editorWith([paragraph("메모")]);
  expect(insertTranscriptLine(editor, line, editor.state.doc.content.size)).toBe(true);
  const doc = editor.getJSON() as DocNode;
  expect(doc.content?.map((block) => block.type)).toEqual(["paragraph", "blockquote", "paragraph"]);
  expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
  expect(editor.state.selection.$from.parent.textContent).toBe("");
  editor.destroy();
});

test("a line dropped in a to-do list becomes a to-do", () => {
  const editor = editorWith([
    {
      type: "taskList",
      content: [{ type: "taskItem", attrs: { checked: false }, content: [paragraph("기존")] }],
    },
  ]);
  expect(insertTranscriptLine(editor, line, 3)).toBe(true);
  const doc = editor.getJSON() as DocNode;
  expect(doc.content?.map((block) => block.type)).toEqual(["taskList"]);
  expect(doc.content?.[0]?.content?.length).toBe(2);
  editor.destroy();
});

test("renaming a speaker retitles the quote but leaves what was said", () => {
  const editor = editorWith([paragraph("메모")]);
  insertTranscriptLine(editor, line, 2);
  const before = {
    id,
    lines: [{ speaker: "1", startMs: 1000, endMs: 2000, text: line.text }],
    speakers: {} as Record<string, string>,
  };
  const after = { ...before, speakers: { "1": "한여울" } };
  const tr = editor.state.tr;
  expect(syncSpeakerNames(tr.doc, tr, { before, after, label: (voice) => `화자 ${voice}` })).toBe(
    true,
  );
  editor.view.dispatch(tr);
  const quote = (editor.getJSON() as DocNode).content?.[1];
  expect(quote?.attrs?.nexusSpeaker).toBe("한여울");
  expect(JSON.stringify(quote)).toContain("화자 1 말대로");
  editor.destroy();
});
