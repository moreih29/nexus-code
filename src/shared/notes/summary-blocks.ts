import type { DocNode } from "./markdown";
import type { MeetingOutput as SummaryOutput } from "./summary";
import { summaryOrigin } from "./summary";
import { type SummaryLanguage, summarySpeakers } from "./summary-speakers";
import { recordingMs, type TranscriptRecording } from "./transcript";
import { clockOf } from "./transcript-edits";

function textBlock(type: "heading" | "paragraph", text: string): DocNode {
  return {
    type,
    ...(type === "heading" ? { attrs: { level: 3 } } : {}),
    content: [{ type: "text", text }],
  };
}

export function summaryBlocks(
  recording: TranscriptRecording,
  output: SummaryOutput,
  language: SummaryLanguage,
): DocNode[] {
  const ko = language === "ko";
  const date = new Intl.DateTimeFormat(language, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(recording.startedAt);
  const header = `${ko ? "녹음" : "Recording"} · ${date} · ${clockOf(recordingMs(recording))}`;
  const blocks: DocNode[] = [textBlock("paragraph", header)];
  if (output.summary.length) {
    blocks.push(textBlock("heading", ko ? "요약" : "Summary"), {
      type: "bulletList",
      content: output.summary.map((text) => ({
        type: "listItem",
        content: [textBlock("paragraph", text)],
      })),
    });
  }
  const timestamps = new Set(recording.lines.map(({ startMs }) => Math.round(startMs)));
  const groups = {
    decision: ko ? "결정사항" : "Decisions",
    open: ko ? "미결사항" : "Open questions",
    discussion: ko ? "논의 내용" : "Discussion",
    uncertain: ko ? "확인 필요" : "Needs review",
  };
  for (const [kind, title] of Object.entries(groups)) {
    const points = output.findings?.filter((f) => f.kind === kind);
    if (!points?.length) continue;
    blocks.push(textBlock("heading", title), {
      type: "bulletList",
      content: points.map(({ text, atMs }) => ({
        type: "listItem",
        attrs: { nexusAt: atMs !== null && timestamps.has(atMs) ? atMs : null },
        content: [textBlock("paragraph", text)],
      })),
    });
  }
  if (output.todos.length) {
    const speakers = new Map(summarySpeakers(recording, language).map((s) => [s.key, s]));

    blocks.push(textBlock("heading", ko ? "할 일" : "To-dos"), {
      type: "taskList",
      content: output.todos.map(({ text, speaker, atMs, requester, due }) => ({
        type: "taskItem",
        attrs: {
          checked: false,
          nexusSpeaker: (speaker && speakers.get(speaker)?.name) ?? null,
          nexusVoice: (speaker && speakers.get(speaker)?.voice) ?? null,
          nexusAt: atMs !== null && timestamps.has(atMs) ? atMs : null,
        },
        content: [
          textBlock(
            "paragraph",
            [
              text,
              requester && speakers.has(requester)
                ? (ko ? "요청 " : "Requested by ") + speakers.get(requester)?.name
                : null,
              due ? (ko ? "기한 " : "Due ") + due : null,
              speaker && speakers.has(speaker) ? null : ko ? "담당 미정" : "Unassigned",
            ]
              .filter(Boolean)
              .join(" · "),
          ),
        ],
      })),
    });
  }
  const nexusOrigin = summaryOrigin(recording.id);
  return blocks.map((block) => ({
    ...block,
    attrs: {
      ...block.attrs,
      nexusOrigin,
      nexusGenerated: signature(block),
    },
  }));
}

export function generatedText(node: DocNode): string {
  return node.text ?? (node.content ?? []).map(generatedText).join("\n");
}

function signature(block: DocNode) {
  const content = generatedText(block);
  let hash = 2166136261;
  for (let i = 0; i < content.length; i++) hash = Math.imul(hash ^ content.charCodeAt(i), 16777619);
  return [block.type, content.length, hash >>> 0].join(":");
}

export function protectedSummaryBlock(block: DocNode): boolean {
  function touched(node: DocNode): boolean {
    return Boolean(
      node.attrs?.nexusLink ||
        node.attrs?.checked ||
        node.marks?.length ||
        node.content?.some(touched),
    );
  }
  return block.attrs?.nexusGenerated !== signature(block) || touched(block);
}
