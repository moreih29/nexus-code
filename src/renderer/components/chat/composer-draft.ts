import type { Dispatch, SetStateAction } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ModeSet } from "../../../shared/sessions/chat-modes";
import { draftFrom, draftToKeep } from "../../services/chat/kept-chats";
import type { ImageBlock } from "../../services/chat/model";
import type { QueuedMessage } from "../../services/chat/transport/queue";
import { keptWork } from "../../services/kept-work";
import type { NoteChoice } from "../../services/notes/choices";

export interface ComposerController {
  readonly key: string;
  readonly claudeProfileDefaultModel?: string;
  readonly modes?: ModeSet;
  send(text: string, images?: ImageBlock[]): Promise<void>;
  sendNow?(text: string, images?: ImageBlock[]): Promise<void>;
  submitLocal?(text: string, images: ImageBlock[], now: boolean): Promise<void>;
  readHeldNow?(): Promise<void>;
  enqueue(text: string, images?: ImageBlock[]): void;
  removeQueued(id: string): QueuedMessage | undefined;
  takeBackQueued?(id: string): Promise<QueuedMessage | undefined>;
  withdraw?(sentUuid: string): Promise<boolean>;
  interrupt(): Promise<unknown>;
  clearDraft(): void;
  attach(name: string, data: string): Promise<string>;
  upload?(file: File): Promise<string>;
  sendUploaded?(
    how: "send" | "now" | "queue",
    text: string,
    images: ImageBlock[],
    uploads: readonly string[],
  ): Promise<void>;
  submitPeer?(
    how: "send" | "now" | "queue",
    text: string,
    images: ImageBlock[],
    files: readonly ComposerAttachment[],
  ): boolean;
  readonly maxAttachments?: number;
  fileSuggestions(query: string): Promise<string[]>;
  supports(subtype: string): boolean;
  setPermissionMode(mode: string): Promise<unknown>;
  setModel(model: string): Promise<unknown>;
  setEffort(level: string): Promise<unknown>;
  revealed?(seq: number): void;
}

export interface ComposerAttachment {
  id: number;
  file: File;
  path?: string;
  unbufferedSize?: number;
}

export interface ComposerContents {
  text: string;
  images: ImageBlock[];
  files: ComposerAttachment[];
}

export interface LocalDraft extends ComposerContents {
  notes: NoteChoice[];
}

export const EMPTY_DRAFT: LocalDraft = { text: "", images: [], files: [], notes: [] };

export function useLocalDraft(key: string | undefined) {
  const [draft, setDraft] = useState<LocalDraft>(() => {
    const kept = key === undefined ? undefined : draftFrom(keptWork.get("draft", key));
    return kept ? { ...EMPTY_DRAFT, ...kept } : EMPTY_DRAFT;
  });
  const current = useRef(draft);
  const update = useCallback(
    (next: LocalDraft) => {
      current.current = next;
      setDraft(next);
      if (key !== undefined) keptWork.keep("draft", key, () => draftToKeep(next));
    },
    [key],
  );
  const setters = useMemo(() => {
    const setter =
      <K extends keyof LocalDraft>(field: K): Dispatch<SetStateAction<LocalDraft[K]>> =>
      (action) => {
        const before = current.current;
        const value = typeof action === "function" ? action(before[field]) : action;
        if (value !== before[field]) update({ ...before, [field]: value });
      };
    return {
      setText: setter("text"),
      setImages: setter("images"),
      setFiles: setter("files"),
      setNotes: setter("notes"),
    };
  }, [update]);
  return { ...draft, ...setters, current, update };
}

export type LocalDraftState = ReturnType<typeof useLocalDraft>;

export interface FailedDraft {
  draft: LocalDraft;
  id: string;
}

export type ComposerComposition = ComposerContents & {
  setFiles: Dispatch<SetStateAction<ComposerAttachment[]>>;
  setText: Dispatch<SetStateAction<string>>;
  setImages: Dispatch<SetStateAction<ImageBlock[]>>;
  current(): ComposerContents;
  clearSubmitted(draft: ComposerContents): void;
};
