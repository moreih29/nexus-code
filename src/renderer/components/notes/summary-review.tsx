import type { Editor } from "@tiptap/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { type DocNode, docToMarkdown } from "../../../shared/notes/markdown";
import { type RecordingSummary, summaryOrigin } from "../../../shared/notes/summary";
import {
  generatedText,
  protectedSummaryBlock,
  summaryBlocks,
} from "../../../shared/notes/summary-blocks";
import { notesApi } from "../../services/notes/api";
import { transcriptKey, useTranscriptsStore } from "../../services/notes/transcripts";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { DialogHeader } from "../ui/dialog-header";
import { showToast } from "../ui/toast";

export function reviewPlan(blocks: DocNode[], draft: DocNode[], origin: string) {
  const current = blocks.filter((b) => b.attrs?.nexusOrigin === origin);
  const tasks = current.flatMap((b) => (b.type === "taskList" ? (b.content ?? []) : []));
  const known = new Set(tasks.map(generatedText));
  const remove = new Set(current.filter((b) => b.type !== "taskList" && !protectedSummaryBlock(b)));
  const next = draft.flatMap((block): DocNode[] => {
    if (block.type !== "taskList") return [block];
    const fresh = block.content?.filter(
      (item) =>
        !known.has(generatedText(item)) &&
        !tasks.some((t) => t.attrs?.nexusAt != null && t.attrs.nexusAt === item.attrs?.nexusAt),
    );
    return fresh?.length ? [{ ...block, content: fresh }] : [];
  });
  if (tasks.length && !next.some((b) => b.type === "taskList") && draft.at(-1)?.type === "taskList")
    next.pop();
  if (tasks.length && !next.some((b) => b.type === "taskList")) {
    const heading = current[current.findIndex((b) => b.type === "taskList") - 1];
    if (heading?.type === "heading") remove.delete(heading);
  }
  return { current, remove, next };
}
function ComparisonText({ content }: { content: DocNode[] }) {
  return (
    <div className="mt-2 flex flex-col gap-1.5 break-words">
      {content.map((block) => {
        const text = docToMarkdown({ type: "doc", content: [block] })
          .trim()
          .replace(/^### /, "")
          .replace(/^- /gm, "• ");
        return block.type === "heading" ? (
          <strong
            key={text + String(block.attrs?.nexusGenerated)}
            className="mt-2 text-[var(--state-info-fg)]"
          >
            {text}
          </strong>
        ) : (
          <p key={block.type + text} className="whitespace-pre-wrap">
            {text}
          </p>
        );
      })}
    </div>
  );
}

export function SummaryReview({
  editor,
  summary,
  workspaceId,
  noteId,
  recordingId,
  flush,
}: {
  editor: Editor;
  summary: Extract<RecordingSummary, { state: "review" }>;
  workspaceId: string;
  noteId: string;
  recordingId: string;
  flush: () => Promise<boolean>;
}) {
  const { t } = useTranslation("notes");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const recording = useTranscriptsStore((s) =>
    s.byNote[transcriptKey(workspaceId, noteId)]?.recordings.find((r) => r.id === recordingId),
  );
  if (!recording || editor.isDestroyed) return null;
  const origin = summaryOrigin(recordingId);
  const blocks = (editor.getJSON() as DocNode).content ?? [];
  const draft = summaryBlocks(recording, summary.draft, summary.language);
  const { current, next, remove } = reviewPlan(blocks, draft, origin);
  const proposed = [...next, ...current.filter((block) => !remove.has(block))];
  const finish = async (apply: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (apply) {
        if (!(await flush()) || editor.isDestroyed) throw Error();
        const { doc, tr, schema } = editor.state;
        const latest = (editor.getJSON() as DocNode).content ?? [];
        if (JSON.stringify(latest) !== JSON.stringify(blocks)) throw Error();
        let anchor = doc.content.size;
        const ranges: { pos: number; end: number }[] = [];
        doc.forEach((node, pos, index) => {
          if (node.attrs.nexusOrigin !== origin) return;
          anchor = Math.min(anchor, pos);
          if (remove.has(blocks[index])) ranges.push({ pos, end: pos + node.nodeSize });
        });
        for (const { pos, end } of ranges.reverse()) tr.delete(pos, end);
        tr.insert(
          tr.mapping.map(anchor),
          next.map((b) => schema.nodeFromJSON(b)),
        );
        editor.view.dispatch(tr);
        if (!(await flush())) throw Error();
      }
      if (!(await notesApi.dismissSummary(workspaceId, noteId, recordingId, summary.runId)))
        throw Error();
      setOpen(false);
    } catch {
      showToast({ kind: "error", message: t("summary.actionFailed") });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-(--radius-control) border border-border px-3 py-2 text-app-ui-sm">
      <span className="flex-1">{t("meeting.ready")}</span>
      <Button size="sm" onClick={() => setOpen(true)}>
        {t("meeting.compare")}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void finish(false)}>
        {t("meeting.keep")}
      </Button>
      {open && (
        <Dialog open onOpenChange={setOpen} size="xl">
          <DialogHeader title={t("meeting.compare")} description={t("meeting.keepDetails")} />
          <div className="my-4 grid max-h-[55vh] grid-cols-2 gap-3 overflow-y-auto text-app-ui-sm">
            {[current, proposed].map((content, i) => (
              <div
                key={i === 0 ? "old" : "new"}
                className="min-w-0 rounded-(--radius-control) border border-border p-3"
              >
                <b>{t(i === 0 ? "meeting.old" : "meeting.new")}</b>
                <ComparisonText content={content} />
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => void finish(false)}>
              {t("meeting.keep")}
            </Button>
            <Button disabled={busy || !next.length} onClick={() => void finish(true)}>
              {t("meeting.apply")}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
