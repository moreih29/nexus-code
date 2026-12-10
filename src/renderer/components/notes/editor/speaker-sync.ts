import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { quoteOrigin, summaryOrigin } from "../../../../shared/notes/summary";
import {
  renameSpeakersIn,
  type SpeakerRename,
  type SummaryLanguage,
  speakerRenames,
} from "../../../../shared/notes/summary-speakers";
import type { TranscriptRecording } from "../../../../shared/notes/transcript";

type Recording = Pick<TranscriptRecording, "id" | "lines" | "speakers" | "speakerNumbers">;

export interface SpeakerChange {
  before: Recording;
  after: Recording;
  label: (voice: string) => string;
}

function summaryLanguageOf(block: ProseMirrorNode): SummaryLanguage {
  return block.textContent.startsWith("녹음") ? "ko" : "en";
}

function retitleTask(
  tr: Transaction,
  node: ProseMirrorNode,
  pos: number,
  renames: readonly SpeakerRename[],
  name: (voice: string) => string,
) {
  const voice = node.attrs.nexusVoice;
  const speaker = node.attrs.nexusSpeaker;
  let next: string | undefined;
  if (typeof voice === "string") {
    if (renames.some((r) => r.voice === voice)) next = name(voice);
  } else if (typeof speaker === "string") {
    next = renames.find((r) => r.from === speaker.trim())?.to;
  }
  if (next !== undefined && next !== speaker) tr.setNodeAttribute(pos, "nexusSpeaker", next);
}

function renameText(
  tr: Transaction,
  block: ProseMirrorNode,
  start: number,
  renames: readonly SpeakerRename[],
) {
  const edits: Array<{ from: number; to: number; node: ProseMirrorNode }> = [];
  block.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const text = renameSpeakersIn(node.text, renames);
    if (text === node.text) return;
    const from = start + 1 + pos;
    edits.push({ from, to: from + node.nodeSize, node: node.type.schema.text(text, node.marks) });
  });
  for (const { from, to, node } of edits.reverse()) tr.replaceWith(from, to, node);
}

export function syncSpeakerNames(
  doc: ProseMirrorNode,
  tr: Transaction,
  { before, after, label }: SpeakerChange,
): boolean {
  const origin = summaryOrigin(after.id);
  const changed = new Set<string>();
  for (const language of ["ko", "en"] as const) {
    for (const rename of speakerRenames(before, after, language)) changed.add(rename.voice);
  }
  if (!changed.size) return false;
  const blocks: Array<{ pos: number; node: ProseMirrorNode }> = [];
  doc.forEach((node, pos) => {
    if (node.attrs.nexusOrigin === origin) blocks.push({ pos, node });
  });
  const language = blocks.length ? summaryLanguageOf(blocks[0].node) : "en";
  const summaryRenames = speakerRenames(before, after, language);
  const summaryName = new Map(summaryRenames.map((r) => [r.voice, r.to]));
  const steps = tr.steps.length;
  const quoted = quoteOrigin(after.id);
  doc.descendants((node, pos, parent) => {
    const quote = node.type.name === "blockquote" && node.attrs.nexusOrigin === quoted;
    if (node.type.name !== "taskItem" && !quote) return;
    const own = quote || node.attrs.nexusOrigin === origin;
    const inSummary = parent?.type.name === "taskList" && parent.attrs.nexusOrigin === origin;
    if (own) {
      const renames = [...changed].map((voice) => ({
        voice,
        from: before.speakers[voice]?.trim() || label(voice),
        to: after.speakers[voice]?.trim() || label(voice),
      }));
      retitleTask(tr, node, pos, renames, (voice) => after.speakers[voice]?.trim() || label(voice));
    } else if (inSummary) {
      retitleTask(tr, node, pos, summaryRenames, (voice) => summaryName.get(voice) ?? label(voice));
    }
  });
  for (const { pos, node } of blocks.reverse()) {
    renameText(tr, node, tr.mapping.slice(steps).map(pos), summaryRenames);
  }
  return tr.steps.length > steps;
}
