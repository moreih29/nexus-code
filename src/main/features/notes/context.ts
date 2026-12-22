import * as path from "node:path";
import { type BrowserWindow, shell } from "electron";
import type { DocNode } from "../../../shared/notes/markdown";
import { DEFAULT_RECORDING_SUMMARY_SETTINGS } from "../../../shared/notes/summary";
import { imageBlock, type NoteLocation } from "../../../shared/notes/types";
import type { NoteChanged } from "../../../shared/types/notes";
import type { WorkspaceMeta } from "../../../shared/types/workspace";
import { broadcast } from "../../infra/ipc-router";
import { appErrors } from "../../infra/recent-errors";
import { VoicePrints } from "../voice-print";
import { getActiveAppWindow, getAppWindows } from "../window/app-windows";
import { NoteError, NotesStore } from "./store";
import { noteIdOf } from "./store-support";
import { NotesSummary, type NotesSummaryOptions, type SummaryTarget } from "./summary";
import {
  IMAGE_EXTS,
  type NoteRecording,
  type NotesFeature,
  noteLocationOf,
  type TrackWrite,
} from "./support";

export interface NotesChannelOptions {
  userData: string;
  workspaces: () => readonly WorkspaceMeta[];
  notificationsEnabled?: () => boolean;
  summary?: Pick<NotesSummaryOptions, "settings" | "language" | "profile" | "runClaude">;
}

export function createNotesContext(opts: NotesChannelOptions) {
  const store = new NotesStore(path.join(opts.userData, "notes"), (dir) => shell.trashItem(dir));
  const writes = new Set<Promise<unknown>>();
  const trackWrite: TrackWrite = (write) => {
    const pending = write();
    writes.add(pending);
    const forget = () => writes.delete(pending);
    void pending.then(forget, forget);
    return pending;
  };
  const locationOf = (workspaceId: string): NoteLocation => {
    const all = opts.workspaces();
    const meta = all.find((w) => w.id === workspaceId);
    if (!meta) throw new NoteError("not-found", `no workspace ${workspaceId}`);
    return noteLocationOf(meta, all);
  };
  const changed = (event: NoteChanged) => broadcast("notes", "changed", event);
  const linksChanged = (locationKey: string, noteId: string) =>
    broadcast("notes", "linksChanged", { locationKey, noteId });
  const cardAdded = (locationKey: string, noteId: string, card: object, updatedAt: number) =>
    broadcast("notes", "blocksAdded", {
      locationKey,
      noteId,
      blocks: [card as Record<string, unknown>],
      updatedAt,
    });
  const voicePrints = new VoicePrints(path.join(__dirname, "voice-print-host.js"));
  const visibleNotes = new Map<number, Map<string, string>>();
  const noteKey = (locationKey: string, noteId: string) => JSON.stringify([locationKey, noteId]);
  const isWindowVisible = (win: BrowserWindow) => win.isVisible() && !win.isMinimized();
  const isNoteVisible = (key: string) =>
    getAppWindows().some(
      (win) =>
        isWindowVisible(win) &&
        Array.from(visibleNotes.get(win.webContents.id)?.values() ?? []).includes(key),
    );
  const notifySummary = async (
    locationKey: string,
    noteId: string,
    runId: string,
    todos: number,
  ) => {
    const key = noteKey(locationKey, noteId);
    if (isNoteVisible(key)) return;
    const workspaces = opts.workspaces();
    const matchesLocation = (item: WorkspaceMeta) =>
      noteLocationOf(item, workspaces).key === locationKey;
    const workspace =
      workspaces.find((item) => !item.task && matchesLocation(item)) ??
      workspaces.find(matchesLocation);
    if (!workspace || !getActiveAppWindow()) return;
    const { title } = await store.read(noteLocationOf(workspace, workspaces), noteId);
    if (isNoteVisible(key)) return;
    const active = getActiveAppWindow();
    const destination =
      active && isWindowVisible(active)
        ? active
        : (getAppWindows().find(isWindowVisible) ?? active);
    destination?.webContents.send("ipc:event", "notes", "summaryCompleted", {
      workspaceId: workspace.id,
      noteId,
      title,
      runId,
      todos,
    });
  };

  const recordings = new Map<number, NoteRecording>();
  const pendingRecordings = new Map<number, { workspaceId: string }>();
  const forgetWorkspace = (workspaceId: string): void => {
    for (const byWindow of [recordings, pendingRecordings]) {
      for (const [senderId, value] of byWindow) {
        if (value.workspaceId === workspaceId) byWindow.delete(senderId);
      }
    }
  };
  const watched = new Set<number>();
  const recording = (): NoteRecording | undefined => {
    let last: NoteRecording | undefined;
    for (const r of recordings.values()) if (!last || r.at > last.at) last = r;
    return last;
  };
  const retitle = (noteId: string, title: string) => {
    for (const r of recordings.values()) if (r.noteId === noteId) r.title = title;
  };

  const attachPhoto: NotesFeature["attachPhoto"] = (workspaceId, noteId, bytes, ext, name) =>
    trackWrite(async () => {
      const location = locationOf(workspaceId);
      const asset = await store.addPhoto(location, noteId, bytes, ext, name);
      broadcast("notes", "photoAdded", {
        locationKey: location.key,
        noteId,
        src: asset.src,
        name: asset.name,
      });
      changed({ locationKey: location.key, noteId, change: "saved" });
      return asset;
    });

  const create: NotesFeature["create"] = (workspaceId, title, key) =>
    trackWrite(async () => {
      const location = locationOf(workspaceId);
      if (key !== undefined) {
        const made = await store.read(location, noteIdOf(key)).catch(() => null);
        if (made) return made;
      }
      const note = await store.create(location, title, key && noteIdOf(key));
      changed({ locationKey: location.key, noteId: note.id, change: "created" });
      return note;
    });
  const recordingLines: NotesFeature["recordingLines"] = async (
    workspaceId,
    noteId,
    recordingId,
  ) => {
    const location = locationOf(workspaceId);
    await store.read(location, noteId);
    const file = await store.readTranscript(location, noteId);
    return file.recordings.find((recording) => recording.id === recordingId)?.lines.length;
  };
  const addRecording: NotesFeature["addRecording"] = (workspaceId, noteId, recording) =>
    trackWrite(async () => {
      if ((await recordingLines(workspaceId, noteId, recording.id)) !== undefined) return;
      const location = locationOf(workspaceId);
      await store.editTranscript(location, noteId, [{ id: recording.id, after: recording }]);
      broadcast("notes", "recordingStored", { locationKey: location.key, noteId, recording });
      changed({ locationKey: location.key, noteId, change: "saved" });
      if (recording.skipSummary) return;
      void summary
        .summarize({ location, noteId, recordingId: recording.id }, "auto")
        .catch(() => {});
    });
  const addTakeAudio: NotesFeature["addTakeAudio"] = (workspaceId, noteId, part) =>
    trackWrite(async () => {
      const location = locationOf(workspaceId);
      const { received, recording } = await store.receiveTakeAudio(location, noteId, part);
      if (recording) {
        broadcast("notes", "recordingStored", { locationKey: location.key, noteId, recording });
        changed({ locationKey: location.key, noteId, change: "saved" });
      }
      return received;
    });
  const remove: NotesFeature["remove"] = (workspaceId, noteId) =>
    trackWrite(async () => {
      const location = locationOf(workspaceId);
      await store.read(location, noteId);
      await store.remove(location, noteId);
      changed({ locationKey: location.key, noteId, change: "removed" });
    });
  const appendAtLocation = (
    location: NoteLocation,
    noteId: string,
    blocks: DocNode[],
    under?: string,
  ) =>
    trackWrite(async () => {
      await store.appendBlocks(location, noteId, blocks, under);
      broadcast("notes", "blocksAdded", {
        locationKey: location.key,
        noteId,
        blocks: blocks as unknown as Record<string, unknown>[],
        ...(under !== undefined ? { under } : {}),
      });
      changed({ locationKey: location.key, noteId, change: "saved" });
    });
  const append: NotesFeature["append"] = (workspaceId, noteId, blocks, under) =>
    appendAtLocation(locationOf(workspaceId), noteId, blocks, under);
  const summary = new NotesSummary({
    store,
    settings: opts.summary?.settings ?? (() => DEFAULT_RECORDING_SUMMARY_SETTINGS),
    language: opts.summary?.language ?? (() => "en"),
    profile: opts.summary?.profile ?? (() => null),
    runClaude: opts.summary?.runClaude ?? (async () => ({ error: { kind: "missing" } })),
    append: ({ location, noteId }, blocks) => appendAtLocation(location, noteId, blocks),
    recordError: appErrors.record,
    onState: (locationKey, noteId, recordingId, state) => {
      broadcast("notes", "summaryChanged", { locationKey, noteId, recordingId, summary: state });
      if (state.state === "done" && !state.seen) {
        void notifySummary(locationKey, noteId, state.runId, state.todos).catch(() => {});
      }
    },
    onRemoved: ({ location, noteId }, origin) => {
      broadcast("notes", "blocksRemoved", { locationKey: location.key, noteId, origin });
      changed({ locationKey: location.key, noteId, change: "saved" });
    },
  });
  const summaryTarget = ({
    workspaceId,
    noteId,
    recordingId,
  }: {
    workspaceId: string;
    noteId: string;
    recordingId: string;
  }): SummaryTarget => ({ location: locationOf(workspaceId), noteId, recordingId });
  const reportLine: NotesFeature["reportLine"] = (tab, noteId, report) =>
    trackWrite(async () => {
      const location = locationOf(tab.workspaceId);
      const place = { locationKey: location.key, noteId };
      return store.reportLine(location, tab, noteId, report, {
        resultSaved: () => linksChanged(location.key, noteId),
        documentWritten: (updatedAt) => {
          broadcast("notes", "lineReported", { ...place, ...report, updatedAt });
          changed({ ...place, change: "saved" });
        },
      });
    });
  const addAsset: NotesFeature["addAsset"] = (workspaceId, noteId, bytes, name) =>
    trackWrite(async () => {
      const location = locationOf(workspaceId);
      await store.read(location, noteId);
      const ext = IMAGE_EXTS[path.extname(name).toLowerCase()];
      if (ext) {
        const asset = await store.addImage(location, noteId, bytes, ext, name);
        return { asset, block: imageBlock(asset) };
      }
      const asset = await store.addFileBytes(location, noteId, bytes, name);
      return {
        asset,
        block: { type: "noteFile", attrs: { src: asset.src, name: asset.name, size: asset.size } },
      };
    });
  return {
    opts,
    store,
    writes,
    trackWrite,
    locationOf,
    changed,
    linksChanged,
    cardAdded,
    voicePrints,
    visibleNotes,
    noteKey,
    isWindowVisible,
    isNoteVisible,
    notifySummary,
    recordings,
    pendingRecordings,
    forgetWorkspace,
    watched,
    recording,
    retitle,
    attachPhoto,
    create,
    addRecording,
    recordingLines,
    addTakeAudio,
    remove,
    appendAtLocation,
    append,
    summary,
    summaryTarget,
    reportLine,
    addAsset,
  };
}

export type NotesContext = ReturnType<typeof createNotesContext>;
