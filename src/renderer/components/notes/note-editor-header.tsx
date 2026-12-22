import type { Editor } from "@tiptap/react";
import { Bot, FolderOpen, MoreHorizontal, ScrollText, Trash2 } from "lucide-react";
import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { notesApi } from "../../services/notes/api";
import type { NoteSaveState } from "../../services/notes/save";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { NoteCardInsertMenu } from "./conversation-chips";
import { RecordControls } from "./record-controls";
import { SendToAgent } from "./send-to-agent";

export function NoteHeader({
  workspaceId,
  noteId,
  noteTitle,
  workspaceName,
  rootPath,
  editor,
  titleInput,
  saveState,
  canShowTranscript,
  agentOpen,
  setAgentOpen,
  setTranscriptOpen,
  typeTitle,
  nameTab,
  titleNow,
  flush,
  remove,
}: {
  workspaceId: string;
  noteId: string;
  noteTitle: string;
  workspaceName: string;
  rootPath: string;
  editor: Editor | null;
  titleInput: RefObject<HTMLInputElement | null>;
  saveState: NoteSaveState;
  canShowTranscript: boolean;
  agentOpen: boolean;
  setAgentOpen: (open: boolean) => void;
  setTranscriptOpen: (open: boolean) => void;
  typeTitle: (value: string) => void;
  nameTab: () => void;
  titleNow: () => string;
  flush: () => Promise<boolean>;
  remove: () => Promise<void>;
}) {
  const { t } = useTranslation("notes");
  return (
    <div className="flex shrink-0 flex-wrap items-start gap-2 border-b border-border px-6 pt-3 pb-2.5">
      <div className="flex min-w-48 flex-1 flex-col gap-0.5">
        <input
          ref={titleInput}
          defaultValue={noteTitle}
          onChange={(e) => typeTitle(e.target.value)}
          onBlur={nameTab}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" || e.key === "ArrowDown") {
              e.preventDefault();
              editor?.commands.focus("start");
            }
          }}
          placeholder={t("editor.titlePlaceholder")}
          className="w-full bg-transparent text-[17px] font-semibold text-foreground outline-none placeholder:text-muted-foreground"
          data-testid="note-title"
        />
        <span className="flex min-w-0 items-center text-app-micro text-muted-foreground">
          <span className="truncate">
            {workspaceName} · {t("editor.kept")} ·&nbsp;
          </span>
          <span className="shrink-0" aria-live="polite">
            {saveState === "saving"
              ? t("editor.saving")
              : saveState === "error"
                ? t("editor.saveError")
                : t("editor.saved")}
          </span>
        </span>
      </div>
      <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
        {canShowTranscript && (
          <button
            type="button"
            className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-(--radius-control) border border-border px-2.5 text-app-ui-sm text-foreground hover:bg-[var(--state-hover-bg)]"
            onClick={() => setTranscriptOpen(true)}
            data-testid="note-show-transcript"
          >
            <ScrollText className="size-3.5" aria-hidden="true" />
            {t("transcript.show")}
          </button>
        )}
        <RecordControls
          workspaceId={workspaceId}
          noteId={noteId}
          onStart={() => setTranscriptOpen(true)}
        />
        <SendToAgent
          open={agentOpen}
          onOpenChange={setAgentOpen}
          workspaceId={workspaceId}
          cwd={rootPath}
          noteId={noteId}
          title={titleNow}
          beforeSend={flush}
          trigger={
            <button
              type="button"
              className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-(--radius-control) border border-border px-2.5 text-app-ui-sm text-foreground hover:bg-[var(--state-hover-bg)]"
              data-testid="note-to-agent"
            >
              <Bot className="size-3.5" aria-hidden="true" />
              {t("editor.toAgent")}
            </button>
          }
        />
        <DropdownMenuRoot>
          <DropdownMenuTrigger>
            <button
              type="button"
              aria-label={t("editor.more")}
              title={t("editor.more")}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-(--radius-control) text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground"
            >
              <MoreHorizontal className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <NoteCardInsertMenu />
            <DropdownMenuItem onSelect={() => void notesApi.revealNote(workspaceId, noteId)}>
              <span className="flex items-center gap-2">
                <FolderOpen className="size-3.5" aria-hidden="true" />
                {t("editor.reveal")}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void remove()}>
              <span className="flex items-center gap-2">
                <Trash2 className="size-3.5" aria-hidden="true" />
                {t("editor.delete")}
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuRoot>
      </div>
    </div>
  );
}
