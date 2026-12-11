import type { Dispatch, RefObject, SetStateAction } from "react";
import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ipcCallResult } from "../../ipc/client";
import { fileMention } from "../../services/chat/composer-input";
import {
  canRestoreFailedDraft,
  type PeerSendState,
  waitForPeerSend,
} from "../../services/chat/composer-submit";
import type { ImageBlock, UserItem } from "../../services/chat/model";
import { base64Of } from "../../services/chat/picked-attachment";
import type { QueuedMessage } from "../../services/chat/transport/queue";
import { chatNoteTarget, sendWithNoteMentions } from "../../services/notes/chat-link";
import type { useChatNotes } from "../../services/notes/chat-notes";
import { useVoiceStore } from "../../state/stores/voice";
import { showToast } from "../ui/toast";
import { showError } from "./composer-chips";
import {
  type ComposerAttachment,
  type ComposerComposition,
  type ComposerContents,
  type ComposerController,
  EMPTY_DRAFT,
  type FailedDraft,
  type LocalDraft,
  type LocalDraftState,
} from "./composer-draft";
import type { useComposerDictation } from "./dictation";
import { surfaceChatSendError } from "./send-error";

export function useComposerSubmit({
  controller,
  composition,
  localDraft,
  chatNotes,
  dictation,
  canSend,
  blocked,
  running,
  onCommand,
  peerSend,
  attachmentReads,
  setSending,
  setFailedDrafts,
}: {
  controller: ComposerController;
  composition: ComposerComposition | undefined;
  localDraft: LocalDraftState;
  chatNotes: ReturnType<typeof useChatNotes>;
  dictation: ReturnType<typeof useComposerDictation>;
  canSend: boolean;
  blocked: boolean;
  running: boolean;
  onCommand: ((text: string) => boolean) | undefined;
  peerSend: PeerSendState | undefined;
  attachmentReads: RefObject<number>;
  setSending: Dispatch<SetStateAction<boolean>>;
  setFailedDrafts: Dispatch<SetStateAction<FailedDraft[]>>;
}) {
  const { t } = useTranslation();
  const submitting = useRef(false);
  const latestPeerSend = useRef(peerSend);
  const waitForPeer = useRef<ReturnType<typeof waitForPeerSend> | null>(null);
  useLayoutEffect(() => {
    latestPeerSend.current = peerSend;
    waitForPeer.current?.check();
  });
  useLayoutEffect(
    () => () => {
      waitForPeer.current?.cancel();
      waitForPeer.current = null;
    },
    [],
  );
  const clear = (draft: ComposerContents) => {
    if (composition) composition.clearSubmitted(draft);
    else localDraft.update(EMPTY_DRAFT);
  };

  const withAttachments = async (
    body: string,
    files: ComposerAttachment[],
  ): Promise<{ message: string; uploads: string[] }> => {
    if (files.length === 0) return { message: body, uploads: [] };
    const upload = controller.upload?.bind(controller);
    if (upload) {
      return { message: body, uploads: await Promise.all(files.map((a) => upload(a.file))) };
    }
    const paths = await Promise.all(
      files.map(
        async (attachment) =>
          attachment.path ??
          controller.attach(attachment.file.name, await base64Of(attachment.file)),
      ),
    );
    const mentions = paths.map(fileMention).join(" ");
    return { message: body.trim() ? `${body}\n\n${mentions}` : mentions, uploads: [] };
  };

  const submit = async (how: "send" | "queue" | "now", dictated?: string) => {
    if (dictation.active) {
      if (canSend) dictation.finish((heard) => void submitRef.current(how, heard));
      return;
    }
    const pressed = composition?.current() ?? localDraft.current.current;
    const { images, files } = pressed;
    const body = dictated ?? pressed.text;
    const notes = chatNotes ? localDraft.current.current.notes : EMPTY_DRAFT.notes;
    const hasBody = body.trim() !== "" || images.length > 0 || files.length > 0 || notes.length > 0;
    if (blocked || submitting.current || attachmentReads.current > 0 || !hasBody) return;
    const peer = latestPeerSend.current;
    if (composition && peer && !peer.ready) {
      const { until } = peer;
      if (until === undefined || Date.now() >= until) {
        showToast({ kind: "error", message: t("chat.composer.peer_wait_offline") });
        return;
      }
      submitting.current = true;
      setSending(true);
      const sameDraft = () => attachmentReads.current === 0 && composition.current() === pressed;
      const ready = () => latestPeerSend.current?.ready === true;
      const waiting = waitForPeerSend(until, ready, sameDraft);
      waitForPeer.current = waiting;
      const decision = await waiting.result;
      if (waitForPeer.current !== waiting) return;
      waitForPeer.current = null;
      submitting.current = false;
      setSending(false);
      if (decision === "changed" || !sameDraft()) {
        showToast({ kind: "info", message: t("chat.composer.peer_wait_changed") });
      } else if (decision === "send" && ready()) {
        void submitRef.current(how, dictated);
      } else if (decision === "offline" || decision === "send") {
        showToast({ kind: "error", message: t("chat.composer.peer_wait_offline") });
      }
      return;
    }
    if (images.length === 0 && files.length === 0 && notes.length === 0 && onCommand?.(body)) {
      clear(pressed);
      return;
    }
    const max = controller.maxAttachments;
    if (max !== undefined && images.length + files.length > max) {
      showToast({ kind: "warning", message: t("chat.composer.too_many_attachments", { max }) });
      return;
    }
    const as = how === "queue" && running ? "queue" : how === "now" && running ? "now" : "send";
    const heard = dictation.takeHeard();
    if (heard && useVoiceStore.getState().collectTerms) {
      void ipcCallResult("remote", "recordDictation", { heard, sent: body.slice(0, 20_000) });
    }
    if (controller.submitPeer) {
      if (controller.submitPeer(as, body, images, files)) clear(pressed);
      return;
    }
    const submitted = { text: body, images, files, notes };
    submitting.current = true;
    setSending(true);
    clear(pressed);
    try {
      const target = chatNotes && notes.length ? chatNoteTarget(chatNotes.chat) : undefined;
      const linked = await sendWithNoteMentions(body, notes, target, async (textWithNotes) => {
        const { message, uploads } = await withAttachments(textWithNotes, files);
        if (uploads.length > 0 && controller.sendUploaded) {
          await controller.sendUploaded(as, message, images, uploads);
        } else if (as === "queue") {
          controller.enqueue(message, images);
        } else if (controller.submitLocal) {
          await controller.submitLocal(message, images, as === "now");
        } else if (as === "now" && controller.sendNow) {
          await controller.sendNow(message, images);
        } else {
          await controller.send(message, images);
        }
      });
      if (!linked) showToast({ kind: "error", message: t("notes:conversations.saveError") });
    } catch (error) {
      const restore = canRestoreFailedDraft(localDraft.current.current, "failed");
      if (restore) {
        localDraft.update(submitted);
      } else {
        const id = crypto.randomUUID();
        setFailedDrafts((previous) => [...previous, { draft: submitted, id }]);
      }
      surfaceChatSendError(error, restore ? "restored" : "retained");
    } finally {
      submitting.current = false;
      setSending(false);
    }
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;
  return submit;
}

export function useTakeBack({
  controller,
  setText,
  setImages,
  areaRef,
  waiting,
  lastTakeBack,
  canWithdraw,
  localDraft,
  setFailedDrafts,
}: {
  controller: ComposerController;
  setText: Dispatch<SetStateAction<string>>;
  setImages: Dispatch<SetStateAction<ImageBlock[]>>;
  areaRef: RefObject<HTMLTextAreaElement | null>;
  waiting: readonly UserItem[];
  lastTakeBack: QueuedMessage | undefined;
  canWithdraw: boolean;
  localDraft: LocalDraftState;
  setFailedDrafts: Dispatch<SetStateAction<FailedDraft[]>>;
}) {
  const { t } = useTranslation();
  const withdrawing = useRef(new Set<string>());
  const putBack = (item: { text: string; images: ImageBlock[] }, before: boolean) => {
    if (before) {
      setText((prev) => (prev ? `${item.text}\n${prev}` : item.text));
      setImages((prev) => [...item.images, ...prev]);
      requestAnimationFrame(() => areaRef.current?.setSelectionRange(0, 0));
    } else {
      setText((prev) => (prev ? `${prev}\n${item.text}` : item.text));
      setImages((prev) => [...prev, ...item.images]);
      areaRef.current?.focus();
    }
  };

  const takeBackWaiting = async (item: UserItem, into: "before" | "after" | "nowhere") => {
    const uuid = item.sentUuid;
    if (!uuid || !controller.withdraw || withdrawing.current.has(uuid)) return;
    withdrawing.current.add(uuid);
    try {
      if (!(await controller.withdraw(uuid))) {
        showToast({ kind: "info", message: t("chat.queue.already_read") });
      } else if (into !== "nowhere") {
        putBack(item, into === "before");
      }
    } catch (err) {
      showError(err as Error);
    } finally {
      withdrawing.current.delete(uuid);
    }
  };

  const takeBackQueued = async (id: string, before: boolean) => {
    try {
      const item = controller.takeBackQueued
        ? await controller.takeBackQueued(id)
        : controller.removeQueued(id);
      if (item) putBack(item, before);
    } catch (err) {
      showError(err as Error);
    }
  };

  const takeBackLast = () => {
    if (lastTakeBack) {
      void takeBackQueued(lastTakeBack.id, true);
      return;
    }
    const sent = waiting.filter((item) => !withdrawing.current.has(item.sentUuid ?? ""));
    const lastSent = sent[sent.length - 1];
    if (lastSent && canWithdraw) void takeBackWaiting(lastSent, "before");
  };

  const pullBack = (id: string) => void takeBackQueued(id, false);
  const removeFailedDraft = (id: string) =>
    setFailedDrafts((previous) => previous.filter((entry) => entry.id !== id));
  const restoreFailedDraft = (draft: LocalDraft, id: string) => {
    const current = localDraft.current.current;
    localDraft.update({
      text: [current.text, draft.text].filter(Boolean).join("\n"),
      images: [...current.images, ...draft.images],
      files: [...current.files, ...draft.files],
      notes: [
        ...new Map([...current.notes, ...draft.notes].map((note) => [note.noteId, note])).values(),
      ],
    });
    removeFailedDraft(id);
    areaRef.current?.focus();
  };
  return { takeBackWaiting, takeBackLast, pullBack, removeFailedDraft, restoreFailedDraft };
}
