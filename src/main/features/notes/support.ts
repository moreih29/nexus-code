import { ipcContract } from "../../../shared/ipc/contract";
import { ipcErr } from "../../../shared/ipc/result";
import type { LineReport } from "../../../shared/notes/line-report";
import type { NoteConversation } from "../../../shared/notes/links";
import type { DocNode } from "../../../shared/notes/markdown";
import type { TranscriptRecording } from "../../../shared/notes/transcript";
import type { NoteAsset, NoteContent, NoteLocation } from "../../../shared/notes/types";
import type { NoteChanged } from "../../../shared/types/notes";
import {
  rootPathFromLocation,
  type WorkspaceMeta,
  workspaceLocationKey,
} from "../../../shared/types/workspace";
import type { CallContext } from "../../infra/ipc-router/router-state";
import { NoteError, type NotesStore } from "./store";
import type { TakeAudioPart } from "./take-audio";

export const c = ipcContract.notes.call;
export const NOTE_WRITE_CALLS: readonly string[] = [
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

export const MIME: Record<string, string> = {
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
  ".m4a": "audio/mp4",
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
  create(workspaceId: string, title: string, key?: string): Promise<NoteContent>;
  addRecording(workspaceId: string, noteId: string, recording: TranscriptRecording): Promise<void>;
  recordingLines(
    workspaceId: string,
    noteId: string,
    recordingId: string,
  ): Promise<number | undefined>;
  addTakeAudio(workspaceId: string, noteId: string, part: TakeAudioPart): Promise<number>;
  remove(workspaceId: string, noteId: string): Promise<void>;
  append(workspaceId: string, noteId: string, blocks: DocNode[], under?: string): Promise<void>;
  reportLine(tab: NoteConversation, noteId: string, report: LineReport): Promise<boolean>;
  addAsset(
    workspaceId: string,
    noteId: string,
    bytes: Uint8Array,
    name: string,
  ): Promise<{ asset: NoteAsset; block: DocNode }>;
}

export const IMAGE_EXTS: Readonly<Record<string, string>> = {
  ".png": "png",
  ".jpg": "jpg",
  ".jpeg": "jpg",
  ".gif": "gif",
  ".webp": "webp",
};

export type NoteCall = (args: unknown, ctx?: CallContext) => unknown;
export type TrackWrite = <T>(write: () => Promise<T>) => Promise<T>;

export function withNoteErrors(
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
