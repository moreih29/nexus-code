import i18next from "i18next";
import { create } from "zustand";
import { mergeTranscripts } from "../../../shared/notes/merge";
import {
  EMPTY_TRANSCRIPT,
  numberSpeakers,
  type TranscriptEdit,
  type TranscriptFile,
  type TranscriptRecording,
} from "../../../shared/notes/transcript";
import { cutText } from "../../../shared/util/cut-text";
import { showToast } from "../../components/ui/toast";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import { notesApi } from "./api";
import { failureKind } from "./document-sync";
import { SAVE_RETRY_MS } from "./save";

export const TRANSCRIPT_SAVE_DELAY_MS = 800;
const MAX_CONFLICTS = 5;

interface TranscriptsState {
  byNote: Record<string, TranscriptFile>;
}

export const useTranscriptsStore = create<TranscriptsState>(() => ({ byNote: {} }));

export function transcriptKey(workspaceId: string, noteId: string): string {
  const workspaces = useWorkspacesStore.getState().workspaces;
  const parentId = workspaces.find((workspace) => workspace.id === workspaceId)?.task?.parentId;
  const owner =
    parentId && workspaces.some((workspace) => workspace.id === parentId) ? parentId : workspaceId;
  return `${owner}/${noteId}`;
}

const loading = new Map<string, Promise<TranscriptFile>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const writes = new Map<string, Promise<void>>();
const savedFiles = new Map<string, TranscriptFile>();
const storedWhileLoading = new Map<string, TranscriptRecording[]>();
const failures = new Map<string, number>();
let toldSaveFailure = false;

const withSpeakerNumbers = (file: TranscriptFile): TranscriptFile => ({
  ...file,
  recordings: file.recordings.map((r) => (r.speakerNumbers ? r : numberSpeakers(r))),
});

export function loadTranscript(workspaceId: string, noteId: string): Promise<TranscriptFile> {
  const key = transcriptKey(workspaceId, noteId);
  const have = useTranscriptsStore.getState().byNote[key];
  if (have) return Promise.resolve(have);
  let pending = loading.get(key);
  if (!pending) {
    pending = notesApi
      .readTranscript(workspaceId, noteId)
      .catch((error: unknown) => {
        console.warn("[notes] transcript not read", error);
        return null;
      })
      .then((file) => {
        if (!file) return useTranscriptsStore.getState().byNote[key] ?? EMPTY_TRANSCRIPT;
        if (loading.get(key) !== pending) return EMPTY_TRANSCRIPT;
        const now = useTranscriptsStore.getState().byNote[key];
        if (now) return now;
        const numbered = withSpeakerNumbers(file);
        savedFiles.set(key, numbered);
        useTranscriptsStore.setState((s) => ({ byNote: { ...s.byNote, [key]: numbered } }));
        const stored = storedWhileLoading.get(key) ?? [];
        storedWhileLoading.delete(key);
        for (const recording of stored) applyStored(key, recording);
        return useTranscriptsStore.getState().byNote[key] ?? numbered;
      })
      .finally(() => {
        if (loading.get(key) === pending) {
          loading.delete(key);
          storedWhileLoading.delete(key);
        }
      });
    loading.set(key, pending);
  }
  return pending;
}

export function updateTranscript(
  workspaceId: string,
  noteId: string,
  change: (file: TranscriptFile) => TranscriptFile,
): void {
  const key = transcriptKey(workspaceId, noteId);
  const before = useTranscriptsStore.getState().byNote[key] ?? EMPTY_TRANSCRIPT;
  const next = change(before);
  if (next === before) return;
  useTranscriptsStore.setState((s) => ({ byNote: { ...s.byNote, [key]: next } }));
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => void flushTranscript(workspaceId, noteId), TRANSCRIPT_SAVE_DELAY_MS),
  );
}

export function updateRecording(
  workspaceId: string,
  noteId: string,
  recordingId: string,
  change: (recording: TranscriptRecording) => TranscriptRecording,
): void {
  updateTranscript(workspaceId, noteId, (file) => {
    let changed = false;
    const recordings = file.recordings.map((r) => {
      if (r.id !== recordingId) return r;
      const next = change(r);
      if (next !== r) changed = true;
      return next;
    });
    return changed ? { ...file, recordings } : file;
  });
}

export function flushTranscript(
  workspaceId: string,
  noteId: string,
  announce = false,
  reportFailure = false,
): Promise<void> {
  const key = transcriptKey(workspaceId, noteId);
  clearTimeout(timers.get(key));
  timers.delete(key);
  const before = writes.get(key) ?? Promise.resolve();
  if (!useTranscriptsStore.getState().byNote[key]) return before;
  const write = before.then(async () => {
    const file = useTranscriptsStore.getState().byNote[key];
    if (!file) return;
    let next = file;
    for (let conflicts = 0; ; conflicts++) {
      const saved = savedFiles.get(key) ?? EMPTY_TRANSCRIPT;
      const edits = changedRecordings(saved, next);
      if (!edits.length && !announce) return;
      try {
        await notesApi.saveTranscript(workspaceId, noteId, edits, announce);
        if (useTranscriptsStore.getState().byNote[key]) savedFiles.set(key, next);
        return;
      } catch (error) {
        if (failureKind(error) !== "conflict" || conflicts >= MAX_CONFLICTS) throw error;
      }
      const stored = withSpeakerNumbers(await notesApi.readTranscript(workspaceId, noteId));
      const shown = useTranscriptsStore.getState().byNote[key];
      if (!shown) return;
      const base = savedFiles.get(key) ?? EMPTY_TRANSCRIPT;
      next = mergeTranscripts(base, shown, stored);
      savedFiles.set(key, stored);
      useTranscriptsStore.setState((s) => ({ byNote: { ...s.byNote, [key]: next } }));
    }
  });
  const reported = write.then(
    () => {
      failures.delete(key);
      toldSaveFailure = false;
    },
    (error: unknown) => {
      console.warn("[notes] transcript not saved", error);
      retryLater(workspaceId, noteId, key, error);
      if (toldSaveFailure) return;
      toldSaveFailure = true;
      showToast({
        kind: "error",
        message:
          failureKind(error) === "conflict"
            ? i18next.t("notes:transcript.saveConflict")
            : i18next.t("notes:transcript.saveFailed", {
                message: error instanceof Error ? error.message : String(error),
              }),
      });
    },
  );
  writes.set(key, reported);
  void reported.then(() => {
    if (writes.get(key) === reported) writes.delete(key);
  });
  return reportFailure ? write : reported;
}

function retryLater(workspaceId: string, noteId: string, key: string, error: unknown): void {
  const kind = failureKind(error);
  if (kind === "not-found" || kind === "bad-request") return;
  if (timers.has(key) || !useTranscriptsStore.getState().byNote[key]) return;
  const failed = failures.get(key) ?? 0;
  failures.set(key, failed + 1);
  const wait = SAVE_RETRY_MS[Math.min(failed, SAVE_RETRY_MS.length - 1)];
  timers.set(
    key,
    setTimeout(() => void flushTranscript(workspaceId, noteId), wait),
  );
}

export async function flushPendingTranscripts(): Promise<boolean> {
  const results = await Promise.allSettled(
    [...new Set([...timers.keys(), ...writes.keys()])].map((key) => {
      const slash = key.indexOf("/");
      return flushTranscript(key.slice(0, slash), key.slice(slash + 1), false, true);
    }),
  );
  return results.every(({ status }) => status === "fulfilled");
}

function changedRecordings(saved: TranscriptFile, file: TranscriptFile): TranscriptEdit[] {
  const previous = new Map(saved.recordings.map((recording) => [recording.id, recording]));
  const edits: TranscriptEdit[] = [];
  for (const after of file.recordings) {
    const before = previous.get(after.id);
    previous.delete(after.id);
    if (before !== after) edits.push({ id: after.id, ...(before && { before }), after });
  }
  for (const [id, before] of previous) edits.push({ id, before });
  return edits;
}

export function nameSpeaker(
  workspaceId: string,
  noteId: string,
  recordingId: string,
  key: string,
  name: string,
): void {
  updateRecording(workspaceId, noteId, recordingId, (r) => {
    const speakers = { ...r.speakers };
    const trimmed = cutText(name.trim(), 80);
    if (trimmed) speakers[key] = trimmed;
    else delete speakers[key];
    const next = { ...r, speakers };
    return r.speakerNumbers ? numberSpeakers(next) : next;
  });
}

export async function removeRecording(
  workspaceId: string,
  noteId: string,
  recordingId: string,
  text: boolean,
): Promise<void> {
  await flushTranscript(workspaceId, noteId, false, true);
  const key = transcriptKey(workspaceId, noteId);
  const removal = (writes.get(key) ?? Promise.resolve()).then(async () => {
    const base = savedFiles.get(key) ?? EMPTY_TRANSCRIPT;
    const stored = await notesApi.removeRecording(workspaceId, noteId, recordingId, text);
    savedFiles.set(key, stored);
    useTranscriptsStore.setState((s) => ({
      byNote: { ...s.byNote, [key]: mergeTranscripts(base, s.byNote[key] ?? base, stored) },
    }));
  });
  const settled = removal.catch(() => {});
  writes.set(key, settled);
  void settled.then(() => {
    if (writes.get(key) === settled) writes.delete(key);
  });
  await removal;
  await flushTranscript(workspaceId, noteId);
}

function withStored(file: TranscriptFile, stored: TranscriptRecording): TranscriptFile {
  const at = file.recordings.findIndex((r) => r.id === stored.id);
  if (at < 0) return { ...file, recordings: [...file.recordings, stored] };
  const { audioRemoved: _removed, ...rest } = file.recordings[at] as TranscriptRecording;
  const next = {
    ...rest,
    takes: stored.takes,
    ...(stored.audioRemoved ? { audioRemoved: true } : {}),
  };
  return { ...file, recordings: file.recordings.with(at, next) };
}

export function applyStoredRecording(noteId: string, stored: TranscriptRecording): void {
  const ofNote = (key: string) => key.slice(key.indexOf("/") + 1) === noteId;
  for (const key of loading.keys()) {
    if (!ofNote(key) || useTranscriptsStore.getState().byNote[key]) continue;
    storedWhileLoading.set(key, [...(storedWhileLoading.get(key) ?? []), stored]);
  }
  for (const key of Object.keys(useTranscriptsStore.getState().byNote)) {
    if (ofNote(key)) applyStored(key, stored);
  }
}

function applyStored(key: string, stored: TranscriptRecording): void {
  const shown = useTranscriptsStore.getState().byNote[key];
  if (!shown) return;
  const saved = savedFiles.get(key) ?? EMPTY_TRANSCRIPT;
  const savedNext = withStored(saved, stored);
  const before = saved.recordings.find((r) => r.id === stored.id);
  const now = shown.recordings.find((r) => r.id === stored.id);
  const savedRecording = savedNext.recordings.find((r) => r.id === stored.id);
  const shownNext =
    now && now === before && savedRecording
      ? {
          ...shown,
          recordings: shown.recordings.map((r) => (r.id === stored.id ? savedRecording : r)),
        }
      : withStored(shown, stored);
  savedFiles.set(key, savedNext);
  useTranscriptsStore.setState((s) => ({ byNote: { ...s.byNote, [key]: shownNext } }));
}

export function startRecordingStoredListener(): () => void {
  return notesApi.onRecordingStored(({ noteId, recording }) =>
    applyStoredRecording(noteId, recording),
  );
}

export function dropTranscript(workspaceId: string, noteId: string): void {
  const key = transcriptKey(workspaceId, noteId);
  loading.delete(key);
  storedWhileLoading.delete(key);
  savedFiles.delete(key);
  failures.delete(key);
  clearTimeout(timers.get(key));
  timers.delete(key);
  useTranscriptsStore.setState((s) => {
    const { [key]: _gone, ...rest } = s.byNote;
    return { byNote: rest };
  });
}

export function dropRemovedTranscripts(workspaceIds: ReadonlySet<string>, noteId?: string): void {
  const keys = new Set([...Object.keys(useTranscriptsStore.getState().byNote), ...loading.keys()]);
  for (const key of keys) {
    const slash = key.indexOf("/");
    const workspaceId = key.slice(0, slash);
    const id = key.slice(slash + 1);
    if (noteId ? id === noteId : workspaceIds.has(workspaceId)) dropTranscript(workspaceId, id);
  }
}
