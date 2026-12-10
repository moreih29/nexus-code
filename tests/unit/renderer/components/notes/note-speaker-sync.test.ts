import { expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import { TaskList } from "@tiptap/extension-list";
import StarterKit from "@tiptap/starter-kit";
import {
  NoteSummaryAttributes,
  NoteTaskItem,
} from "../../../../../src/renderer/components/notes/editor/extensions";
import { syncSpeakerNames } from "../../../../../src/renderer/components/notes/editor/speaker-sync";
import {
  insertTranscriptTask,
  type TranscriptTask,
  transcriptTaskAt,
} from "../../../../../src/renderer/components/notes/editor/transcript-task";
import { summaryTaskTimes } from "../../../../../src/renderer/components/notes/summary-task-times";
import type { DocNode } from "../../../../../src/shared/notes/markdown";
import { renameSpeakersIn, speakerRenames } from "../../../../../src/shared/notes/summary-speakers";

const id = "r1234567abcd";
const origin = `summary:${id}`;
const lines = [
  { speaker: "1", startMs: 0, endMs: 900, text: "배포는 제가 할게요" },
  { speaker: "2", startMs: 1000, endMs: 1900, text: "테스트 먼저 볼게요" },
];
const unnamed = { id, lines, speakers: {} as Record<string, string> };
const named = { ...unnamed, speakers: { "1": "한여울" } };
const label = (voice: string) => `화자 ${voice}`;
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

test("renaming a speaker replaces whole names only", () => {
  const renames = [
    { voice: "1", from: "화자 1", to: "한여울" },
    { voice: "2", from: "Kim", to: "Lee" },
  ];
  expect(renameSpeakersIn("화자 1이 배포, 화자 10은 대기", renames)).toBe(
    "한여울이 배포, 화자 10은 대기",
  );
  expect(renameSpeakersIn("Kim and Kimchi", renames)).toBe("Lee and Kimchi");
  expect(
    renameSpeakersIn("A와 B", [
      { voice: "1", from: "A", to: "B" },
      { voice: "2", from: "B", to: "A" },
    ]),
  ).toBe("B와 A");
});

test("only speakers whose name changed are renamed", () => {
  expect(speakerRenames(unnamed, named, "ko")).toEqual([
    { voice: "1", from: "화자 1", to: "한여울" },
  ]);
  expect(speakerRenames(named, unnamed, "en")).toEqual([
    { voice: "1", from: "한여울", to: "Speaker 1" },
  ]);
  expect(speakerRenames(named, { ...named, speakers: { "1": "한여울" } }, "ko")).toEqual([]);
});

test("a renamed speaker follows into the summary and its to-dos", () => {
  const editor = editorWith([
    {
      type: "paragraph",
      attrs: { nexusOrigin: origin },
      content: [{ type: "text", text: "녹음 · 12월 9일 · 0:02" }],
    },
    {
      type: "bulletList",
      attrs: { nexusOrigin: origin },
      content: [{ type: "listItem", content: [paragraph("화자 1이 배포 담당, 화자 2는 테스트")] }],
    },
    {
      type: "taskList",
      attrs: { nexusOrigin: origin },
      content: [
        {
          type: "taskItem",
          attrs: { checked: false, nexusSpeaker: "화자 1", nexusVoice: "1", nexusAt: 0 },
          content: [paragraph("배포하기")],
        },
        {
          type: "taskItem",
          attrs: { checked: false, nexusSpeaker: "화자 2", nexusAt: 1000 },
          content: [paragraph("테스트 보기")],
        },
      ],
    },
    paragraph("화자 1 메모는 그대로"),
    {
      type: "taskList",
      content: [
        {
          type: "taskItem",
          attrs: {
            checked: false,
            nexusOrigin: origin,
            nexusSpeaker: "화자 1",
            nexusVoice: "1",
            nexusAt: 0,
          },
          content: [paragraph("화자 1에게 묻기")],
        },
      ],
    },
  ]);
  const tr = editor.state.tr;
  expect(syncSpeakerNames(tr.doc, tr, { before: unnamed, after: named, label })).toBe(true);
  editor.view.dispatch(tr);
  const json = JSON.stringify(editor.getJSON());
  expect(json).toContain("한여울이 배포 담당, 화자 2는 테스트");
  expect(json).toContain("화자 1 메모는 그대로");
  expect(json).toContain("화자 1에게 묻기");
  const speakers: unknown[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "taskItem") speakers.push(node.attrs.nexusSpeaker);
  });
  expect(speakers).toEqual(["한여울", "화자 2", "한여울"]);
  editor.destroy();
});

test("a transcript line becomes a to-do linked to its recording", () => {
  const editor = editorWith([paragraph("회의 메모"), { type: "paragraph" }]);
  const task: TranscriptTask = {
    recordingId: id,
    voice: "1",
    speaker: "한여울",
    at: 0,
    text: " 배포는\n제가 할게요 ",
  };
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  expect(insertTranscriptTask(editor, task)).toBe(true);
  expect(insertTranscriptTask(editor, { ...task, voice: "2", at: 1000, text: "테스트" })).toBe(
    true,
  );
  const doc = editor.getJSON() as DocNode;
  expect(doc.content?.map((block) => block.type)).toEqual(["paragraph", "taskList"]);
  const items = doc.content?.[1]?.content ?? [];
  expect(items.map((item) => item.attrs?.nexusAt)).toEqual([0, 1000]);
  expect(items[0]?.attrs).toMatchObject({
    nexusOrigin: origin,
    nexusSpeaker: "한여울",
    nexusVoice: "1",
  });
  expect(JSON.stringify(items[0])).toContain("배포는 제가 할게요");
  expect(summaryTaskTimes(doc).get(id)).toEqual(new Set([0, 1000]));
  const at = transcriptTaskAt(editor.state.doc, id, { startMs: 900, endMs: 1900 });
  expect(at === undefined ? "" : editor.state.doc.resolve(at).parent.textContent).toBe("테스트");
  expect(transcriptTaskAt(editor.state.doc, id, { startMs: 5000, endMs: 6000 })).toBeUndefined();
  editor.destroy();
});

test("a line dropped on a paragraph goes in after it", () => {
  const editor = editorWith([paragraph("첫 문단"), paragraph("둘째 문단")]);
  const task: TranscriptTask = {
    recordingId: id,
    voice: "2",
    speaker: "화자 2",
    at: 1000,
    text: "테스트",
  };
  expect(insertTranscriptTask(editor, task, 2)).toBe(true);
  const doc = editor.getJSON() as DocNode;
  expect(doc.content?.map((block) => block.type)).toEqual(["paragraph", "taskList", "paragraph"]);
  editor.destroy();
});
