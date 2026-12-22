import i18next from "i18next";
import { z } from "zod";
import { showToast } from "../../components/ui/toast";
import { openOrRevealNoteTab } from "../../state/operations/tabs";
import { recordingInProgress, useRecorderStore } from "./recorder-state";

const TOLD_FOR_MS = 60_000;
const KEY = "nexus.recordingInProgress";

const MarkSchema = z.object({ workspaceId: z.string(), noteId: z.string() });

function tellInterrupted(): void {
  const kept = localStorage.getItem(KEY);
  if (kept === null) return;
  localStorage.removeItem(KEY);
  const mark = MarkSchema.safeParse(JSON.parse(kept));
  if (!mark.success) return;
  const { workspaceId, noteId } = mark.data;
  showToast({
    kind: "warning",
    durationMs: TOLD_FOR_MS,
    message: i18next.t("notes:transcript.interrupted"),
    actions: [
      {
        label: i18next.t("notes:transcript.openNote"),
        onAction: () => openOrRevealNoteTab(workspaceId, noteId),
      },
    ],
  });
}

export function watchInterruptedRecording(): () => void {
  tellInterrupted();
  return useRecorderStore.subscribe(({ phase, workspaceId, noteId }, before) => {
    if (phase === before.phase) return;
    if (recordingInProgress() === "on")
      localStorage.setItem(KEY, JSON.stringify({ workspaceId, noteId }));
    else localStorage.removeItem(KEY);
  });
}
