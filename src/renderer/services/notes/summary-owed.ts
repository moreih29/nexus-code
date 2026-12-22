import { z } from "zod";
import { summarizeIfSettled } from "./second-pass";
import { loadTranscript } from "./transcripts";

const KEY = "nexus.summaryOwed";

const OwedSchema = z.object({
  workspaceId: z.string(),
  noteId: z.string(),
  recordingId: z.string(),
  once: z.boolean(),
});

export function oweSummary(owed: z.infer<typeof OwedSchema>): void {
  localStorage.setItem(KEY, JSON.stringify(owed));
}

export async function summarizeOwed(): Promise<void> {
  const kept = localStorage.getItem(KEY);
  if (kept === null) return;
  localStorage.removeItem(KEY);
  const owed = OwedSchema.safeParse(JSON.parse(kept));
  if (!owed.success) return;
  const { workspaceId, noteId, recordingId, once } = owed.data;
  await loadTranscript(workspaceId, noteId);
  await summarizeIfSettled(workspaceId, noteId, recordingId, once);
}
