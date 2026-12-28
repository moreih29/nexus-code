import { AtSign, FileText, NotebookPen, Paperclip, Pencil, Plus, Slash, X } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { FS_ERROR } from "../../../shared/fs/errors";
import { formatBytes } from "../../../shared/util/format-bytes";
import { isCommandMessage } from "../../services/chat/composer-input";
import { shownFailure } from "../../services/chat/failure-text";
import type { CommandInfo, ImageBlock, UserItem } from "../../services/chat/model";
import type { QueuedMessage } from "../../services/chat/transport/queue";
import type { NoteChoice } from "../../services/notes/choices";
import { fileErrorMessage } from "../../utils/file-error";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { IconButton } from "../ui/icon-button";
import { showToast } from "../ui/toast";
import type { ChatAgent } from "./chat-agent";
import { ChatImage } from "./chat-image";
import { useChatLinks } from "./chat-links";

import type {
  ComposerAttachment,
  ComposerController,
  FailedDraft,
  LocalDraft,
} from "./composer-draft";

export function AttachmentLabel({ attachment }: { attachment: ComposerAttachment }) {
  const { t } = useTranslation();
  const links = useChatLinks();
  const { file, unbufferedSize } = attachment;
  const body = (
    <>
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate">{file.name}</div>
        <div className="text-app-micro text-muted-foreground">
          {formatBytes(unbufferedSize ?? file.size)}
        </div>
      </div>
    </>
  );
  if (!links) return body;
  return (
    <button
      type="button"
      onClick={() => {
        if (unbufferedSize !== undefined) {
          showToast({ kind: "error", message: fileErrorMessage(FS_ERROR.TOO_LARGE) });
        } else {
          links.openFile(file.name, { draft: file });
        }
      }}
      aria-label={`${t("chat.links.look")} · ${file.name}`}
      className="flex min-w-0 flex-1 cursor-zoom-in items-center gap-1.5 rounded-(--radius-control) text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      data-testid="chat-attachment-look"
    >
      {body}
    </button>
  );
}

export function AddMenu({
  onAttach,
  onMention,
  onCommand,
  returnFocus,
}: {
  onAttach: () => void;
  onMention: (() => void) | string;
  onCommand?: () => void;
  returnFocus: () => void;
}) {
  const { t } = useTranslation();
  const typed = useRef(false);
  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger>
        <IconButton label={t("chat.composer.add")} size="md" data-testid="chat-add-menu">
          <Plus className="size-4" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        onCloseAutoFocus={(event) => {
          if (typed.current) {
            event.preventDefault();
            typed.current = false;
            returnFocus();
          }
        }}
      >
        <DropdownMenuItem onSelect={onAttach}>
          <span className="flex items-center gap-2">
            <Paperclip className="size-3.5" />
            {t("chat.composer.attach_file")}
          </span>
        </DropdownMenuItem>
        {typeof onMention === "string" ? (
          <DropdownMenuItem disabled onSelect={() => {}}>
            <span className="flex items-center gap-2">
              <AtSign className="size-3.5" />
              <span className="flex flex-col">
                {t("chat.composer.mention_file")}
                <span className="text-app-micro text-muted-foreground">{onMention}</span>
              </span>
            </span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            onSelect={() => {
              typed.current = true;
              onMention();
            }}
          >
            <span className="flex items-center gap-2">
              <AtSign className="size-3.5" />
              {t("chat.composer.mention_file")}
            </span>
            <DropdownMenuShortcut>@</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {onCommand && (
          <DropdownMenuItem
            onSelect={() => {
              typed.current = true;
              onCommand();
            }}
          >
            <span className="flex items-center gap-2">
              <Slash className="size-3.5" />
              {t("chat.composer.command")}
            </span>
            <DropdownMenuShortcut>/</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

export function DropCue() {
  const { t } = useTranslation();
  return (
    <div
      className="pointer-events-none absolute inset-0 z-30 flex bg-background/70 p-2"
      data-testid="chat-drop-cue"
      aria-hidden
    >
      <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-(--radius-raised) border-2 border-primary/60 border-dashed bg-primary/10">
        <span className="flex size-10 items-center justify-center rounded-full bg-primary/15 text-primary">
          <Paperclip className="size-5" />
        </span>
        <span className="font-medium text-app-body text-foreground">
          {t("chat.composer.drop_title")}
        </span>
        <span className="text-app-ui-sm text-muted-foreground">{t("chat.composer.drop_hint")}</span>
      </div>
    </div>
  );
}

export function QueueRow({
  label,
  item,
  onEdit,
  onRemove,
}: {
  label: string;
  item: { text: string; images: readonly ImageBlock[]; error?: string };
  onEdit?: () => void;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <li className="flex items-center gap-2 rounded-(--radius-control) bg-muted px-2 py-1 text-app-ui-sm">
      <span
        className="shrink-0 text-app-micro text-muted-foreground"
        title={item.error && shownFailure(item.error)}
      >
        {label}
      </span>
      <span className="min-w-0 flex-1 truncate" title={item.text}>
        {item.text || t("chat.queue.images", { count: item.images.length })}
      </span>
      {onEdit && (
        <IconButton label={t("chat.queue.edit")} size="md" onClick={onEdit}>
          <Pencil className="size-3.5" />
        </IconButton>
      )}
      {onRemove && (
        <IconButton label={t("chat.queue.remove")} size="md" onClick={onRemove}>
          <X className="size-3.5" />
        </IconButton>
      )}
    </li>
  );
}

export function ComposerQueue({
  controller,
  program,
  failedDrafts,
  waiting,
  queue,
  cliCommands,
  canWithdraw,
  canTakeBack,
  restoreFailedDraft,
  removeFailedDraft,
  takeBackWaiting,
  pullBack,
}: {
  controller: ComposerController;
  program: ChatAgent;
  failedDrafts: readonly FailedDraft[];
  waiting: readonly UserItem[];
  queue: readonly QueuedMessage[];
  cliCommands: readonly CommandInfo[] | undefined;
  canWithdraw: boolean;
  canTakeBack: boolean;
  restoreFailedDraft: (draft: LocalDraft, id: string) => void;
  removeFailedDraft: (id: string) => void;
  takeBackWaiting: (item: UserItem, into: "before" | "after" | "nowhere") => Promise<void>;
  pullBack: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (waiting.length === 0 && queue.length === 0 && failedDrafts.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1" aria-label={t("chat.queue.aria")}>
      {failedDrafts.map(({ draft, id }) => (
        <QueueRow
          key={id}
          label={t("chat.queue.failed")}
          item={{
            ...draft,
            text:
              draft.text ||
              [
                ...draft.files.map(({ file }) => file.name),
                ...draft.notes.map(({ title }) => title),
              ].join(", "),
          }}
          onEdit={() => restoreFailedDraft(draft, id)}
          onRemove={() => removeFailedDraft(id)}
        />
      ))}
      {waiting.map((item) => (
        <QueueRow
          key={item.key}
          label={
            isCommandMessage(item.text, item.images.length, cliCommands)
              ? t("chat.queue.after_turn")
              : t("chat.queue.label")
          }
          item={item}
          onEdit={canWithdraw ? () => void takeBackWaiting(item, "after") : undefined}
          onRemove={canWithdraw ? () => void takeBackWaiting(item, "nowhere") : undefined}
        />
      ))}
      {queue.map((item) => (
        <QueueRow
          key={item.id}
          label={
            item.status
              ? t(`chat.queue.${item.status}`)
              : item.afterTool !== undefined
                ? t("chat.queue.after_tool")
                : program === "codex" && controller.submitPeer
                  ? t("chat.queue.label")
                  : t("chat.queue.after_turn")
          }
          item={item}
          onEdit={item.status !== "sending" ? () => pullBack(item.id) : undefined}
          onRemove={item.status !== "sending" ? () => controller.removeQueued(item.id) : undefined}
        />
      ))}
      {canTakeBack && (
        <li className="px-2 text-app-micro text-muted-foreground">{t("chat.queue.take_back")}</li>
      )}
    </ul>
  );
}

export function AttachmentStrip({
  images,
  notes,
  files,
  untitled,
  setImages,
  setNoteChips,
  setFiles,
}: {
  images: ImageBlock[];
  notes: readonly NoteChoice[];
  files: readonly ComposerAttachment[];
  untitled: string;
  setImages: Dispatch<SetStateAction<ImageBlock[]>>;
  setNoteChips: Dispatch<SetStateAction<NoteChoice[]>>;
  setFiles: Dispatch<SetStateAction<ComposerAttachment[]>>;
}) {
  const { t } = useTranslation();
  if (images.length === 0 && files.length === 0 && notes.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 px-2 pt-2">
      {images.map((_, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: attachments keep their order
          key={i}
          className="group/img relative"
        >
          <ChatImage
            images={images}
            index={i}
            className="size-14 rounded-(--radius-control) border border-border object-cover"
          />
          <button
            type="button"
            onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
            title={t("chat.composer.remove_image")}
            aria-label={t("chat.composer.remove_image")}
            className="absolute -top-1.5 -right-1.5 rounded-full border border-border bg-popover p-0.5 opacity-0 group-hover/img:opacity-100"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
      {notes.map(({ noteId, title }) => (
        <div
          key={noteId}
          className="flex h-7 max-w-56 items-center gap-1.5 rounded-full border border-border pl-2 pr-1 text-app-ui-sm"
          title={title || untitled}
          data-testid="chat-note-mention"
        >
          <NotebookPen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate">{title || untitled}</span>
          <IconButton
            label={t("notes:connections.removeMention")}
            size="xs"
            onClick={() => setNoteChips((prev) => prev.filter((note) => note.noteId !== noteId))}
          >
            <X className="size-3" />
          </IconButton>
        </div>
      ))}
      {files.map((attachment) => (
        <div
          key={attachment.id}
          className="flex h-14 max-w-56 items-center gap-1.5 rounded-(--radius-control) border border-border px-2 text-app-ui-sm"
          title={attachment.path ?? attachment.file.name}
          data-testid="chat-attachment"
        >
          <AttachmentLabel attachment={attachment} />
          <IconButton
            label={t("chat.composer.remove_file")}
            size="xs"
            onClick={() => setFiles((prev) => prev.filter((f) => f.id !== attachment.id))}
            className="rounded-full"
          >
            <X className="size-3" />
          </IconButton>
        </div>
      ))}
    </div>
  );
}
