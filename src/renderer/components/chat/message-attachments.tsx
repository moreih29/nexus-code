import { FileText, NotebookPen } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { MentionedNote } from "../../../shared/notes/line-report";
import { useChatFiles, useFileLinkSource } from "../../services/chat/chat-files";
import { attachmentTarget, isFolder } from "../../services/chat/composer-input";
import { useChatNotes } from "../../services/notes/chat-notes";
import { openConversationNote } from "../../services/notes/open-conversation-note";
import { cn } from "../../utils/cn";
import { useChatLinks } from "./chat-links";
import { FileKindIcon } from "./file-kind-icon";

export function AttachedFile({ path, namedOnly }: { path: string; namedOnly: boolean }) {
  const { t } = useTranslation();
  const links = useChatLinks();
  const source = useFileLinkSource();
  const grants = useChatFiles()?.open !== undefined;
  const target = attachmentTarget(path);
  const name =
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || path;
  const chip =
    "flex max-w-56 items-center gap-1.5 rounded-(--radius-control) border border-border px-2 py-1 text-app-ui-sm";
  if (!links || namedOnly || isFolder(path) || links.opensAttached?.(target) === false) {
    return (
      <span title={path} className={chip}>
        <FileText className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{name}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() =>
        links.openFile(target, grants && source ? { link: { href: target, source } } : undefined)
      }
      title={path}
      aria-label={`${t("chat.links.look")} · ${name}`}
      className={cn(
        chip,
        "cursor-zoom-in hover:bg-[var(--state-hover-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
      )}
      data-testid="chat-attached-file"
    >
      <FileKindIcon path={path} className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{name}</span>
    </button>
  );
}

export function MentionedNoteChip({ note }: { note: MentionedNote }) {
  const { t } = useTranslation("notes");
  const scope = useChatNotes();
  const title = note.title || t("panel.untitled");
  const chip =
    "flex max-w-56 items-center gap-1.5 rounded-(--radius-control) border border-border px-2 py-1 text-app-ui-sm";
  const content = (
    <>
      <NotebookPen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="truncate">{title}</span>
    </>
  );
  if (!scope) {
    return (
      <span title={title} className={chip}>
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() =>
        openConversationNote(scope.chat.workspaceId, scope.chat.tabId, {
          noteId: note.noteId,
          title: note.title,
          updatedAt: 0,
        })
      }
      title={title}
      className={cn(
        chip,
        "hover:bg-[var(--state-hover-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
      )}
      data-testid="chat-mentioned-note"
    >
      {content}
    </button>
  );
}
