import * as path from "node:path";
import { BrowserWindow, dialog, Notification, powerSaveBlocker, shell } from "electron";
import { ipcOk } from "../../../shared/ipc/result";
import { workspaceLocationKey } from "../../../shared/types/workspace";
import { validateArgs } from "../../infra/ipc-router";
import {
  keepShownNotification,
  showDesktopNotification,
} from "../../infra/platform/desktop-notifications";
import type { NotesContext } from "./context";
import { KeepAwake } from "./keep-awake";
import { c, MIME, type NoteCall, noteLocationOf } from "./support";

export function noteFileCalls(ctx: NotesContext): Record<string, NoteCall> {
  const { opts, store, locationOf, changed, voicePrints, recordings, pendingRecordings, watched } =
    ctx;
  const keepAwake = new KeepAwake(powerSaveBlocker);
  return {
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
      shell.showItemInFolder(path.join(store.noteDir(locationOf(workspaceId), noteId), "note.md"));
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
      keepAwake.set(senderId, now !== null && !now.paused);
      const forget = () => {
        keepAwake.set(senderId, false);
        pendingRecordings.delete(senderId);
        recordings.delete(senderId);
      };
      if (!now) {
        forget();
        return ipcOk(undefined);
      }
      if (!watched.has(senderId)) {
        watched.add(senderId);
        sender.on("render-process-gone", forget);
        sender.once("destroyed", () => {
          forget();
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
    recordingSizes: async (args: unknown) => {
      const { workspaceId, noteId, files } = validateArgs(c.recordingSizes.args, args);
      return ipcOk(await store.recordingSizes(locationOf(workspaceId), noteId, files));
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
      const { workspaceId, noteId, recordingId, text } = validateArgs(c.removeRecording.args, args);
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
  };
}
