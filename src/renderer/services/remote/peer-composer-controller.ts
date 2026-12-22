import i18next from "i18next";
import {
  type ChatPanel,
  type ChatSettings,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_BYTES_CHUNK,
} from "../../../../packages/remote-protocol/src";
import type { IpcResult } from "../../../shared/ipc/result";
import { CHAT_MODES } from "../../../shared/sessions/chat-modes";
import type { ComposerController } from "../../components/chat/composer-draft";
import { ipcCallResult } from "../../ipc/client";
import type { ImageBlock } from "../chat/model";
import type { QueuedMessage } from "../chat/transport/queue";
import { bytesToBase64 } from "../editor/encoding/text-encoding";
import { fitImage } from "./chat-image";
import { sentToPeerChat } from "./peer-chat-sent";
import { heldImagesOf } from "./peer-composer-parts";
import { clearPeerDraft, restorePeerComposition } from "./peer-drafts";
import {
  beginPeerSubmission,
  peerSubmissionHasRoom,
  peerSubmissionsOf,
  recoverPeerSubmission,
  settlePeerSubmission,
} from "./peer-submissions";

export interface PeerChatRef {
  deviceId: string;
  workspaceId: string;
  tabId: string;
}

export const CARD_AFTER_MS = 400;

export function answerInCard(message: string, waited: boolean): boolean {
  return waited || message.length > 160 || message.includes("\n");
}

export const ATTACH_CHARS = Math.floor(MAX_ATTACHMENT_BYTES / 3) * 4;

export class UnconfirmedError extends Error {}

export async function answerOf<T>(sent: Promise<IpcResult<T>>): Promise<T> {
  const result = await sent;
  if (!result.ok) {
    throw result.kind === "send-unconfirmed"
      ? new UnconfirmedError(result.message)
      : new Error(result.message);
  }
  return result.value;
}

export interface PeerComposerDeps {
  ref: PeerChatRef;
  agent: "claude" | "codex";
  settings: () => ChatSettings | null;
  onSettings: (settings: ChatSettings) => void;
  filesRefused: string;
  onError?: (message: string) => void;
  onRevealed?: (seq: number) => void;
  can?: () => ChatPanel["can"];
  held?: () => ChatPanel["held"];
  folders?: () => PeerFolders | undefined;
  call?: typeof ipcCallResult;
  submissionContext?: () => { selfId?: string; baseline: number; showMain?: () => void };
}

export interface PeerFolders {
  root: string;
  cwd: string;
}

export const FOUND_FILES = 50;

export function mentionOf(found: string, { root, cwd }: PeerFolders): string {
  const windows = /^[A-Za-z]:/.test(root) || root.includes("\\");
  const sep = windows ? "\\" : "/";
  const trim = (path: string) => path.replace(/[\\/]+$/, "");
  const base = trim(root);
  const here = trim(cwd);
  const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (same(here, base)) return found;
  const inside = same(here.slice(0, base.length), base) && /[\\/]/.test(here.charAt(base.length));
  const under = inside ? here.slice(base.length + 1).replace(/\\/g, "/") : null;
  if (under !== null && found.startsWith(`${under}/`)) return found.slice(under.length + 1);
  return `${base}${sep}${windows ? found.replace(/\//g, "\\") : found}`;
}

export function peerComposerController(deps: PeerComposerDeps): ComposerController {
  const { ref, agent, filesRefused } = deps;
  const call = deps.call ?? ipcCallResult;
  const can = () => deps.can?.();
  const upload = async (file: File): Promise<string> => {
    const begun = await call("remote", "peerChatUploadBegin", {
      ...ref,
      name: file.name.slice(-255) || "file",
      size: file.size,
      ...(file.type ? { mediaType: file.type.slice(0, 255) } : {}),
    });
    if (!begun.ok) throw new Error(begun.kind === "unsupported" ? filesRefused : begun.message);
    const { uploadId } = begun.value;
    for (let offset = 0; offset < file.size; offset += MAX_BYTES_CHUNK) {
      const piece = new Uint8Array(
        await file.slice(offset, offset + MAX_BYTES_CHUNK).arrayBuffer(),
      );
      await answerOf(
        call("remote", "peerChatUploadChunk", {
          deviceId: ref.deviceId,
          uploadId,
          offset,
          data: bytesToBase64(piece),
        }),
      );
    }
    const ended = await answerOf(
      call("remote", "peerChatUploadEnd", { deviceId: ref.deviceId, uploadId }),
    );
    return ended.attachmentId;
  };
  let suggests = true;
  const fileSuggestions = async (query: string): Promise<string[]> => {
    if (suggests) {
      const asked = await call("remote", "peerChatFileSuggestions", { ...ref, query });
      if (asked.ok) return asked.value.paths;
      if (asked.kind !== "unsupported") return [];
      suggests = false;
    }
    const folders = deps.folders?.();
    const words = query.trim().slice(0, 256);
    if (!folders || !words) return [];
    const found = await call("remote", "peerFilesFind", {
      deviceId: ref.deviceId,
      workspaceId: ref.workspaceId,
      query: words,
      limit: FOUND_FILES,
    });
    return found.ok ? found.value.files.map((file) => mentionOf(file, folders)) : [];
  };
  const configure = async (change: {
    model?: string;
    effort?: string;
    permissionMode?: string;
  }) => {
    deps.onSettings(await answerOf(call("remote", "peerChatConfigure", { ...ref, ...change })));
  };
  const send = async (
    text: string,
    images: ImageBlock[] = [],
    uploads: readonly string[] = [],
    when?: "now" | "after",
    clientNonce?: string,
    dispatch?: () => void,
  ) => {
    const attachments: string[] = [];
    for (const image of images) {
      const fitted = await fitImage(image, { maxChars: ATTACH_CHARS });
      const { attachmentId } = await answerOf(
        call("remote", "peerChatAttach", {
          ...ref,
          mediaType: fitted.mediaType,
          data: fitted.data,
        }),
      );
      attachments.push(attachmentId);
    }
    attachments.push(...uploads);
    dispatch?.();
    return sentToPeerChat(ref, () =>
      call("remote", "peerChatSend", {
        ...ref,
        text,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(when ? { when } : {}),
        ...(clientNonce ? { clientNonce } : {}),
      }),
    );
  };
  const sendChecked = async (
    text: string,
    images?: ImageBlock[],
    uploads?: readonly string[],
    when?: "now" | "after",
  ): Promise<void> => {
    await answerOf(send(text, images, uploads, when));
  };
  const timingOf = (how: "send" | "now" | "queue") =>
    how === "queue" ? "after" : how === "now" && can()?.now ? "now" : undefined;
  const tell = (error: Error) => deps.onError?.(error.message);
  return {
    key: `remote:${ref.deviceId}:${ref.workspaceId}:${ref.tabId}`,
    modes: CHAT_MODES[agent],
    send: (text, images) => sendChecked(text, images),
    sendNow: (text, images) => sendChecked(text, images, [], timingOf("now")),
    ...(agent === "claude"
      ? {
          readHeldNow: async () => {
            if (can()?.hurry) await answerOf(call("remote", "peerChatHurry", ref));
          },
          withdraw: async (itemKey: string) =>
            (await answerOf(call("remote", "peerChatWithdraw", { ...ref, itemKey }))).withdrawn,
        }
      : {}),
    enqueue: (text, images) => {
      void sendChecked(text, images, [], "after").catch(tell);
    },
    removeQueued: (id) => {
      void answerOf(call("remote", "peerChatUnqueue", { ...ref, id })).catch(tell);
      return undefined;
    },
    takeBackQueued: async (id): Promise<QueuedMessage> => {
      const item = deps.held?.()?.find((item) => item.id === id);
      const count = item?.images ?? 0;
      const images = await heldImagesOf(call, ref, id, count);
      if (item?.status && images.length !== count)
        throw new Error("Could not recover all images. The queued message is still on the host.");
      try {
        const { text } = await answerOf(call("remote", "peerChatUnqueue", { ...ref, id }));
        return { id, text, images };
      } catch (error) {
        if (!(error instanceof UnconfirmedError) || !item) throw error;
        tell(error);
        return { id, text: item.text, images };
      }
    },
    interrupt: () => answerOf(call("remote", "peerChatInterrupt", ref)),
    clearDraft: () => clearPeerDraft(ref),
    attach: async () => {
      throw new Error(filesRefused);
    },
    upload,
    sendUploaded: (how, text, images, uploads) => sendChecked(text, images, uploads, timingOf(how)),
    submitPeer: (how, text, images, files) => {
      if (!peerSubmissionHasRoom(ref)) {
        deps.onError?.(i18next.t("chat.message.peer_limit"));
        return false;
      }
      const context = deps.submissionContext?.();
      const timing = timingOf(how);
      const clientDeviceId = can()?.clientNonce === true ? context?.selfId : undefined;
      const entry = beginPeerSubmission(ref, {
        text,
        images,
        files,
        timing,
        baseline: context?.baseline ?? 0,
        clientDeviceId,
      });
      context?.showMain?.();
      let dispatched = false;
      const fail = (error: string, definite = false) => {
        const status = dispatched && !definite ? "unconfirmed" : "failed";
        settlePeerSubmission(ref, entry, { status, error });
        if (
          status === "failed" &&
          peerSubmissionsOf(ref).some((pending) => pending.nonce === entry.nonce) &&
          restorePeerComposition(ref, entry, true)
        ) {
          recoverPeerSubmission(ref, entry.nonce);
          deps.onError?.(error);
        }
      };
      void (async () => {
        const uploads = await Promise.all(files.map(({ file }) => upload(file)));
        const result = await send(
          text,
          images,
          uploads,
          timing,
          clientDeviceId ? entry.nonce : undefined,
          () => {
            dispatched = true;
          },
        );
        if (!result.ok) {
          fail(
            result.message,
            [
              "not-found",
              "permission-denied",
              "unsupported",
              "invalid-args",
              "send-rejected",
            ].includes(result.kind),
          );
          return;
        }
        if (clientDeviceId && result.value.clientNonce !== entry.nonce) {
          fail(i18next.t("chat.message.peer_unconfirmed"));
          return;
        }
        settlePeerSubmission(ref, entry, {
          status: "accepted",
          heldId: result.value.heldId,
          itemKey: result.value.itemKey,
        });
      })().catch((error: Error) => fail(error.message));
      return true;
    },
    maxAttachments: MAX_ATTACHMENTS,
    fileSuggestions,
    supports: (subtype) =>
      subtype === "apply_flag_settings"
        ? (deps.settings()?.options.efforts.length ?? 0) > 0
        : subtype === "file_suggestions" ||
          (subtype === "cancel_async_message" && can()?.withdraw === true),
    setPermissionMode: (permissionMode) => configure({ permissionMode }),
    setModel: (model) => configure({ model }),
    setEffort: (effort) => configure({ effort }),
    revealed: (seq) => deps.onRevealed?.(seq),
  };
}
