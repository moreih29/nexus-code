import * as path from "node:path";
import { BrowserWindow, dialog, Notification, shell } from "electron";
import { ipcContract } from "../../../shared/ipc/contract";
import { ipcErr, ipcOk } from "../../../shared/ipc/result";
import { answerCardBlocks } from "../../../shared/notes/answer-card";
import type { LineReport } from "../../../shared/notes/line-report";
import type { NoteConversation } from "../../../shared/notes/links";
import type { DocNode } from "../../../shared/notes/markdown";
import { DEFAULT_RECORDING_SUMMARY_SETTINGS } from "../../../shared/notes/summary";
import {
  imageBlock,
  type NoteAsset,
  type NoteContent,
  type NoteLocation,
} from "../../../shared/notes/types";
import type { NoteChanged } from "../../../shared/types/notes";
import {
  rootPathFromLocation,
  type WorkspaceMeta,
  workspaceLocationKey,
} from "../../../shared/types/workspace";
import { broadcast, register, validateArgs } from "../../infra/ipc-router/index";
import type { CallContext } from "../../infra/ipc-router/router-state";
import {
  keepShownNotification,
  showDesktopNotification,
} from "../../infra/platform/desktop-notifications";
import { appErrors } from "../../infra/recent-errors";
import { VoicePrints } from "../voice-print";
import { getActiveAppWindow, getAppWindows } from "../window/app-windows";
import { NoteError, NotesStore } from "./store";
import { NotesSummary, type NotesSummaryOptions, type SummaryTarget } from "./summary";

const c = ipcContract.notes.call;
const NOTE_WRITE_CALLS: readonly string[] = [
  "create",
  "save",
  "addLink",
  "saveAnswer",
  "saveLiveCard",
  "updateLiveAnswer",
  "updateLink",
  "removeLink",
  "summarize",
  "cancel",
  "undo",
  "dismiss",
  "prune",
  "remove",
  "addFiles",
  "addImage",
  "saveSketch",
  "removeLocation",
  "saveTranscript",
  "appendAudio",
  "removeRecording",
] satisfies readonly (keyof typeof c)[];

const MIME: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".excalidraw": "application/json",
  ".json": "application/json",
  ".md": "text/markdown",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
};

export function noteLocationOf(meta: WorkspaceMeta, all: readonly WorkspaceMeta[]): NoteLocation {
  const parent = meta.task ? all.find((w) => w.id === meta.task?.parentId) : undefined;
  const ws = parent ?? meta;
  const loc = ws.location;
  const host =
    loc.kind === "ssh"
      ? `${loc.user ? `${loc.user}@` : ""}${loc.host}${loc.port && loc.port !== 22 ? `:${loc.port}` : ""}`
      : loc.kind === "wsl"
        ? loc.distro
        : undefined;
  return {
    key: workspaceLocationKey(loc),
    kind: loc.kind,
    path: rootPathFromLocation(loc),
    ...(host ? { host } : {}),
    label: ws.name,
  };
}

export interface NoteRecording {
  workspaceId: string;
  noteId: string;
  title: string;
  recordedMs: number;
  at: number;
  paused: boolean;
}

export interface NotesFeature {
  readonly store: NotesStore;
  locationOf(workspaceId: string): NoteLocation;
  changed(event: NoteChanged): void;
  attachPhoto(
    workspaceId: string,
    noteId: string,
    bytes: Uint8Array,
    ext: string,
    name?: string,
  ): Promise<NoteAsset>;
  recording(): NoteRecording | undefined;
  forgetWorkspace(workspaceId: string): void;
  dispose(): void;
  waitForWrites(): Promise<void>;
  create(workspaceId: string, title: string): Promise<NoteContent>;
  append(workspaceId: string, noteId: string, blocks: DocNode[], under?: string): Promise<void>;
  reportLine(tab: NoteConversation, noteId: string, report: LineReport): Promise<boolean>;
  addAsset(
    workspaceId: string,
    noteId: string,
    bytes: Uint8Array,
    name: string,
  ): Promise<{ asset: NoteAsset; block: DocNode }>;
}

const IMAGE_EXTS: Readonly<Record<string, string>> = {
  ".png": "png",
  ".jpg": "jpg",
  ".jpeg": "jpg",
  ".gif": "gif",
  ".webp": "webp",
};

type NoteCall = (args: unknown, ctx?: CallContext) => unknown;
type TrackWrite = <T>(write: () => Promise<T>) => Promise<T>;

function withNoteErrors(
  trackWrite: TrackWrite,
  handlers: Record<string, NoteCall>,
): Record<string, NoteCall> {
  return Object.fromEntries(
    Object.entries(handlers).map(([method, handler]) => [
      method,
      async (args: unknown, ctx?: CallContext) => {
        try {
          if (NOTE_WRITE_CALLS.includes(method)) {
            return await trackWrite(async () => handler(args, ctx));
          }
          return await handler(args, ctx);
        } catch (error) {
          if (!(error instanceof NoteError)) throw error;
          if (error.code === "not-found" || error.code === "conflict") {
            return ipcErr(error.code, error.message, { category: "failed", code: error.code });
          }
          return ipcErr("invalid-args", error.message, {
            category: "invalid-input",
            code: error.code,
          });
        }
      },
    ]),
  );
}

export function registerNotesChannel(opts: {
  userData: string;
  workspaces: () => readonly WorkspaceMeta[];
  notificationsEnabled?: () => boolean;
  summary?: Pick<NotesSummaryOptions, "settings" | "language" | "profile" | "runClaude">;
}): NotesFeature {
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

  const create: NotesFeature["create"] = (workspaceId, title) =>
    trackWrite(async () => {
      const location = locationOf(workspaceId);
      const note = await store.create(location, title);
      changed({ locationKey: location.key, noteId: note.id, change: "created" });
      return note;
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

  register("notes", {
    keepOnRendererClose: NOTE_WRITE_CALLS,
    call: withNoteErrors(trackWrite, {
      list: async (args: unknown) => {
        const { workspaceId } = validateArgs(c.list.args, args);
        return ipcOk(await store.list(locationOf(workspaceId)));
      },
      create: async (args: unknown) => {
        const { workspaceId, title } = validateArgs(c.create.args, args);
        const location = locationOf(workspaceId);
        const note = await store.create(location, title);
        changed({ locationKey: location.key, noteId: note.id, change: "created" });
        return ipcOk(note);
      },
      read: async (args: unknown) => {
        const { workspaceId, noteId } = validateArgs(c.read.args, args);
        return ipcOk(await store.read(locationOf(workspaceId), noteId));
      },
      links: async (args: unknown) => {
        const { workspaceId, noteId } = validateArgs(c.links.args, args);
        return ipcOk(await store.links(locationOf(workspaceId), noteId));
      },
      linksOfConversation: async (args: unknown) => {
        const tab = validateArgs(c.linksOfConversation.args, args);
        return ipcOk(await store.linksOfConversation(locationOf(tab.workspaceId), tab));
      },
      summaries: async (args: unknown) => {
        const { workspaceId, noteId } = validateArgs(c.summaries.args, args);
        return ipcOk(await summary.states(locationOf(workspaceId), noteId));
      },
      summaryVisibility: (args: unknown, ctx) => {
        const { workspaceId, noteId, tabId, visible } = validateArgs(
          c.summaryVisibility.args,
          args,
        );
        const sender = ctx?.sender;
        if (!sender || sender.isDestroyed()) return ipcOk(undefined);
        const tabs = visibleNotes.get(sender.id);
        if (!visible) {
          tabs?.delete(tabId);
        } else {
          const key = noteKey(locationOf(workspaceId).key, noteId);
          if (tabs) tabs.set(tabId, key);
          else {
            visibleNotes.set(sender.id, new Map([[tabId, key]]));
            sender.once("destroyed", () => visibleNotes.delete(sender.id));
          }
        }
        return ipcOk(undefined);
      },
      summarize: async (args: unknown) => {
        const request = validateArgs(c.summarize.args, args);
        return ipcOk(await summary.summarize(summaryTarget(request), request.mode ?? "auto"));
      },
      cancel: async (args: unknown) =>
        ipcOk(await summary.cancel(summaryTarget(validateArgs(c.cancel.args, args)))),
      undo: async (args: unknown) =>
        ipcOk(await summary.undo(summaryTarget(validateArgs(c.undo.args, args)))),
      dismiss: async (args: unknown) =>
        ipcOk(await summary.dismiss(summaryTarget(validateArgs(c.dismiss.args, args)))),
      addLink: async (args: unknown) => {
        const { workspaceId, noteId, link, touchExisting } = validateArgs(c.addLink.args, args);
        const location = locationOf(workspaceId);
        const entry = await store.addLink(location, noteId, link, touchExisting);
        linksChanged(location.key, noteId);
        return ipcOk(entry);
      },
      saveAnswer: async (args: unknown) => {
        const request = validateArgs(c.saveAnswer.args, args);
        const location = locationOf(request.workspaceId);
        const blocks = answerCardBlocks(request.markdown, request.imageAlt);
        if (!blocks.length) throw new NoteError("bad-request", "Empty answer");
        const noteId = request.noteId ?? (await store.create(location)).id;
        let written = false;
        try {
          await store.saveAnswer(
            location,
            noteId,
            { ...request.source, workspaceId: request.workspaceId },
            blocks,
            (card, updatedAt) => {
              written = true;
              cardAdded(location.key, noteId, card, updatedAt);
            },
          );
        } catch (error) {
          if (!written && !request.noteId) await store.remove(location, noteId);
          throw error;
        } finally {
          if (written) {
            linksChanged(location.key, noteId);
            changed({
              locationKey: location.key,
              noteId,
              change: request.noteId ? "saved" : "created",
            });
          }
        }
        return ipcOk({ noteId, saved: written });
      },
      saveLiveCard: async (args: unknown) => {
        const { workspaceId, noteId, source, lastAnswer } = validateArgs(c.saveLiveCard.args, args);
        const location = locationOf(workspaceId);
        let written = false;
        try {
          await store.saveLiveCard(location, noteId, source, lastAnswer, (card, updatedAt) => {
            written = true;
            cardAdded(location.key, noteId, card, updatedAt);
          });
        } finally {
          if (written) {
            linksChanged(location.key, noteId);
            changed({ locationKey: location.key, noteId, change: "saved" });
          }
        }
        return ipcOk(written);
      },
      updateLiveAnswer: async (args: unknown) => {
        const { tab, lastAnswer } = validateArgs(c.updateLiveAnswer.args, args);
        const location = locationOf(tab.workspaceId);
        await store.updateLiveAnswer(location, tab, lastAnswer, (noteId) =>
          linksChanged(location.key, noteId),
        );
        return ipcOk(undefined);
      },
      updateLink: async (args: unknown) => {
        const update = validateArgs(c.updateLink.args, args);
        if ("tab" in update) {
          const location = locationOf(update.tab.workspaceId);
          await store.updateLinksForTab(location, update.tab, (noteId) =>
            linksChanged(location.key, noteId),
          );
        } else {
          const location = locationOf(update.workspaceId);
          if (await store.updateLink(location, update.noteId, update.linkId, update.patch))
            linksChanged(location.key, update.noteId);
        }
        return ipcOk(undefined);
      },
      removeLink: async (args: unknown) => {
        const { workspaceId, noteId, linkId } = validateArgs(c.removeLink.args, args);
        const location = locationOf(workspaceId);
        if (await store.removeLink(location, noteId, linkId)) linksChanged(location.key, noteId);
        return ipcOk(undefined);
      },
      save: async (args: unknown) => {
        const { workspaceId, noteId, title, doc, baseUpdatedAt } = validateArgs(c.save.args, args);
        const location = locationOf(workspaceId);
        const summary = await store.save(location, noteId, {
          ...(title !== undefined ? { title } : {}),
          ...(doc !== undefined ? { doc: doc as never, baseUpdatedAt } : {}),
        });
        changed({ locationKey: location.key, noteId, change: "saved" });
        retitle(noteId, summary.title);
        return ipcOk(summary);
      },
      prune: async (args: unknown) => {
        const { workspaceId, noteId } = validateArgs(c.prune.args, args);
        const location = locationOf(workspaceId);
        const removed = await store.prune(location, noteId);
        if (removed.length) changed({ locationKey: location.key, noteId, change: "saved" });
        return ipcOk(removed);
      },
      remove: async (args: unknown) => {
        const { workspaceId, noteId } = validateArgs(c.remove.args, args);
        const location = locationOf(workspaceId);
        await store.remove(location, noteId);
        changed({ locationKey: location.key, noteId, change: "removed" });
        return ipcOk(undefined);
      },
      addFiles: async (args: unknown) => {
        const { workspaceId, noteId, paths } = validateArgs(c.addFiles.args, args);
        const location = locationOf(workspaceId);
        const out = [];
        for (const p of paths) out.push(await store.addFile(location, noteId, p));
        return ipcOk(out);
      },
      addImage: async (args: unknown) => {
        const { workspaceId, noteId, base64, ext, name } = validateArgs(c.addImage.args, args);
        const bytes = Buffer.from(base64, "base64");
        return ipcOk(
          await store.addImage(
            locationOf(workspaceId),
            noteId,
            bytes,
            ext === "jpeg" ? "jpg" : ext,
            name,
          ),
        );
      },
      saveSketch: async (args: unknown) => {
        const { workspaceId, noteId, sketchId, scene, svg } = validateArgs(c.saveSketch.args, args);
        return ipcOk(
          await store.saveSketch(locationOf(workspaceId), noteId, {
            ...(sketchId ? { id: sketchId } : {}),
            scene,
            svg,
          }),
        );
      },
      readAsset: async (args: unknown) => {
        const { workspaceId, noteId, src } = validateArgs(c.readAsset.args, args);
        const bytes = await store.readAsset(locationOf(workspaceId), noteId, src);
        const mime = MIME[path.extname(src).toLowerCase()] ?? "application/octet-stream";
        return ipcOk({ base64: bytes.toString("base64"), mime });
      },
      openAsset: async (args: unknown) => {
        const { workspaceId, noteId, src } = validateArgs(c.openAsset.args, args);
        const error = await shell.openPath(store.assetPath(locationOf(workspaceId), noteId, src));
        if (error) throw new Error(error);
        return ipcOk(undefined);
      },
      revealAsset: async (args: unknown) => {
        const { workspaceId, noteId, src } = validateArgs(c.revealAsset.args, args);
        shell.showItemInFolder(store.assetPath(locationOf(workspaceId), noteId, src));
        return ipcOk(undefined);
      },
      revealNote: async (args: unknown) => {
        const { workspaceId, noteId } = validateArgs(c.revealNote.args, args);
        shell.showItemInFolder(
          path.join(store.noteDir(locationOf(workspaceId), noteId), "note.md"),
        );
        return ipcOk(undefined);
      },
      pickFiles: async (args: unknown) => {
        const { images } = validateArgs(c.pickFiles.args, args);
        const win = BrowserWindow.getFocusedWindow();
        const options: Electron.OpenDialogOptions = {
          properties: ["openFile", "multiSelections"],
          ...(images
            ? { filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }] }
            : {}),
        };
        const result = win
          ? await dialog.showOpenDialog(win, options)
          : await dialog.showOpenDialog(options);
        return ipcOk(result.canceled ? [] : result.filePaths);
      },
      storage: async () => {
        const all = opts.workspaces();
        const byKey = new Map<string, string[]>();
        for (const w of all) {
          if (w.task) continue;
          const key = workspaceLocationKey(w.location);
          byKey.set(key, [...(byKey.get(key) ?? []), w.id]);
        }
        const entries = await store.storage();
        return ipcOk(entries.map((e) => ({ ...e, workspaceIds: byKey.get(e.location.key) ?? [] })));
      },
      removeLocation: async (args: unknown) => {
        const { key } = validateArgs(c.removeLocation.args, args);
        await store.removeLocation(key);
        const workspaces = opts.workspaces();
        const workspaceIds = workspaces
          .filter((workspace) => noteLocationOf(workspace, workspaces).key === key)
          .map((workspace) => workspace.id);
        changed({ locationKey: key, change: "removed", workspaceIds });
        return ipcOk(undefined);
      },
      recordingAlert: async (args: unknown, ctx) => {
        const { title, body } = validateArgs(c.recordingAlert.args, args);
        const sender = ctx?.sender;
        const win = sender && !sender.isDestroyed() ? BrowserWindow.fromWebContents(sender) : null;
        if (!(opts.notificationsEnabled?.() ?? true) || win?.isFocused()) return ipcOk(undefined);
        showDesktopNotification(() => {
          const notice = new Notification({ title, body });
          notice.on("click", () => {
            if (!win || win.isDestroyed()) return;
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
          });
          keepShownNotification(notice);
          notice.show();
        });
        return ipcOk(undefined);
      },
      recording: async (args: unknown, ctx) => {
        const { now } = validateArgs(c.recording.args, args);
        const sender = ctx?.sender;
        if (!sender || sender.isDestroyed()) return ipcOk(undefined);
        const senderId = sender.id;
        if (!now) {
          pendingRecordings.delete(senderId);
          recordings.delete(senderId);
          return ipcOk(undefined);
        }
        if (!watched.has(senderId)) {
          watched.add(senderId);
          sender.once("destroyed", () => {
            pendingRecordings.delete(senderId);
            recordings.delete(senderId);
            watched.delete(senderId);
          });
        }
        pendingRecordings.set(senderId, now);
        try {
          const before = recordings.get(senderId);
          const title =
            before?.noteId === now.noteId
              ? before.title
              : await store
                  .read(locationOf(now.workspaceId), now.noteId)
                  .then((note) => note.title)
                  .catch(() => "");
          if (pendingRecordings.get(senderId) === now) {
            recordings.set(senderId, {
              workspaceId: now.workspaceId,
              noteId: now.noteId,
              title,
              recordedMs: now.recordedMs,
              at: Date.now(),
              paused: now.paused,
            });
          }
        } finally {
          if (pendingRecordings.get(senderId) === now) pendingRecordings.delete(senderId);
        }
        return ipcOk(undefined);
      },
      readTranscript: async (args: unknown) => {
        const { workspaceId, noteId } = validateArgs(c.readTranscript.args, args);
        return ipcOk(await store.readTranscript(locationOf(workspaceId), noteId));
      },
      saveTranscript: async (args: unknown) => {
        const { workspaceId, noteId, edits, announce } = validateArgs(c.saveTranscript.args, args);
        const location = locationOf(workspaceId);
        await store.editTranscript(location, noteId, edits);
        if (announce) changed({ locationKey: location.key, noteId, change: "saved" });
        return ipcOk(undefined);
      },
      hasRecordingAudio: async (args: unknown) => {
        const { workspaceId, noteId, files } = validateArgs(c.hasRecordingAudio.args, args);
        return ipcOk(await store.hasRecordingAudio(locationOf(workspaceId), noteId, files));
      },
      appendAudio: async (args: unknown) => {
        const { workspaceId, noteId, file, audio } = validateArgs(c.appendAudio.args, args);
        await store.appendAudio(locationOf(workspaceId), noteId, file, audio);
        return ipcOk(undefined);
      },
      voicePrint: async (args: unknown) => {
        const { audio } = validateArgs(c.voicePrint.args, args);
        return ipcOk(await voicePrints.vector(audio));
      },
      removeRecording: async (args: unknown) => {
        const { workspaceId, noteId, recordingId, text } = validateArgs(
          c.removeRecording.args,
          args,
        );
        const location = locationOf(workspaceId);
        const next = await store.removeRecording(location, noteId, recordingId, text ?? false);
        changed({ locationKey: location.key, noteId, change: "saved" });
        return ipcOk(next);
      },
      revealLocation: async (args: unknown) => {
        const { key } = validateArgs(c.revealLocation.args, args);
        const dir = store.locationDir({ key, kind: "local", path: "", label: "" });
        shell.showItemInFolder(path.join(dir, "location.json"));
        return ipcOk(undefined);
      },
    }),
    listen: {
      changed: {},
      linksChanged: {},
      summaryChanged: {},
      summaryCompleted: {},
      blocksAdded: {},
      blocksRemoved: {},
      lineReported: {},
    },
  });

  return {
    store,
    locationOf,
    changed,
    attachPhoto,
    recording,
    forgetWorkspace,
    waitForWrites: async () => {
      const results = await Promise.allSettled(writes);
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
      await summary.waitForIdle();
    },
    dispose: () => {
      summary.dispose();
      visibleNotes.clear();
      pendingRecordings.clear();
      recordings.clear();
      voicePrints.stop();
    },
    create,
    append,
    reportLine,
    addAsset,
  };
}
