import { type Editor, EditorContent, useEditor } from "@tiptap/react";
import i18next from "i18next";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { isEmptyDoc } from "../../../shared/notes/insert";
import type { DocNode } from "../../../shared/notes/markdown";
import { summaryOrigin } from "../../../shared/notes/summary";
import { asksSpeakerCount } from "../../../shared/notes/transcript";
import type { NoteContent } from "../../../shared/notes/types";
import { imageExt, NoteAssetUrls, notesApi } from "../../services/notes/api";
import { noteLocation } from "../../services/notes/conversation";
import {
  createNoteDocumentInbox,
  type NoteDocumentEvent,
} from "../../services/notes/document-inbox";
import { dropRecording, useRecorderStore } from "../../services/notes/recorder";
import {
  dropTranscript,
  loadTranscript,
  transcriptKey,
  useTranscriptsStore,
} from "../../services/notes/transcripts";
import { useNoteSummaries } from "../../services/notes/use-summaries";
import { useVoicePrintAvailable } from "../../services/notes/voice-print";
import { workspaceFilePath } from "../../services/notes/workspace-links";
import { closeNoteTabs, closeTab, openEditorTab } from "../../state/operations";
import { useTabsStore } from "../../state/stores/tabs";
import { useWorkspace, useWorkspacesStore } from "../../state/stores/workspaces";
import { MIME_FILE } from "../../types/workbench-dnd";
import { Button } from "../ui/button";
import { showConfirmDialog } from "../ui/confirm-dialog";
import { showToast } from "../ui/toast";
import { DND_FILE_SURFACE_ATTR } from "../workspace/dnd/markers";
import { NoteAnswerCards } from "./answer-cards";
import { ConversationChips, NoteConversationLinks } from "./conversation-chips";
import { applyAnswerCard } from "./editor/answer-card";
import { noteExtensions } from "./editor/extensions";
import type { NoteHost } from "./editor/host";
import { applyLineReport } from "./editor/line-report";
import { insertTranscriptLine } from "./editor/transcript-quote";
import { MIME_TRANSCRIPT_LINE, readTranscriptTask } from "./editor/transcript-task";
import { NoteHeader } from "./note-editor-header";
import {
  useNoteAssets,
  useNoteDocumentEvents,
  useSpeakerNameSync,
  useTranscriptInserts,
} from "./note-editor-hooks";
import { NoteSelectionMenu } from "./selection-menu";
import { NoteSummaryBanners } from "./summary-banner";
import { sameSummaryTaskTimes, summaryTaskTimes } from "./summary-task-times";
import { NoteTaskControls } from "./task-controls";
import { TranscriptPanel } from "./transcript-panel";
import type { TranscriptJump } from "./transcript-rows";
import { NOTE_FROM_STORE, useNoteSaving, useNoteSync } from "./use-note-saving";

const TAB_TITLE_DELAY_MS = 150;

export function NoteEditor({
  workspaceId,
  tabId,
  noteId,
  isVisible,
  loading,
}: {
  workspaceId: string;
  tabId: string;
  noteId: string;
  isVisible: boolean;
  loading: ReactNode;
}) {
  const { t } = useTranslation("notes");
  const [note, setNote] = useState<NoteContent | null>(null);
  const [missing, setMissing] = useState(false);

  const location = useWorkspacesStore((s) => {
    const workspace = s.workspaces.find((w) => w.id === workspaceId);
    return workspace && noteLocation(workspace, s.workspaces);
  });
  const inbox = useMemo(
    () => createNoteDocumentInbox<NoteDocumentEvent>(location, noteId),
    [location, noteId],
  );
  useLayoutEffect(() => {
    const stopReports = notesApi.onLineReported(inbox.receive);
    const stopCards = notesApi.onBlocksAdded((event) => {
      if (event.updatedAt !== undefined) inbox.receive({ ...event, updatedAt: event.updatedAt });
    });
    return () => {
      stopCards();
      stopReports();
    };
  }, [inbox]);

  useEffect(() => {
    let alive = true;
    notesApi.read(workspaceId, noteId).then(
      (n) => {
        if (alive) setNote(n);
        void notesApi.prune(workspaceId, noteId).catch(() => {});
      },
      () => alive && setMissing(true),
    );
    return () => {
      alive = false;
    };
  }, [workspaceId, noteId]);

  if (missing)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-app-ui-sm text-muted-foreground">
        {t("editor.missing")}
        <Button variant="outline" size="sm" onClick={() => closeTab(workspaceId, tabId)}>
          {t("editor.closeTab")}
        </Button>
      </div>
    );
  if (!note) return loading;
  return (
    <NoteConversationLinks note={{ workspaceId, noteId, tabId }} isVisible={isVisible}>
      <LoadedNote
        workspaceId={workspaceId}
        tabId={tabId}
        note={note}
        locationKey={location}
        isVisible={isVisible}
        receiveDocumentEvent={inbox.attach}
      />
    </NoteConversationLinks>
  );
}

function LoadedNote({
  workspaceId,
  tabId,
  note,
  locationKey,
  isVisible,
  receiveDocumentEvent,
}: {
  workspaceId: string;
  tabId: string;
  note: NoteContent;
  locationKey: string | undefined;
  isVisible: boolean;
  receiveDocumentEvent: (apply: (event: NoteDocumentEvent) => void) => () => void;
}) {
  const { t } = useTranslation("notes");
  const title = useRef(note.title);
  const [agentOpen, setAgentOpen] = useState(false);
  const summaries = useNoteSummaries(workspaceId, note.id, tabId, isVisible);
  const [taskTimes, setTaskTimes] = useState(() => summaryTaskTimes(note.doc));
  const workspace = useWorkspace(workspaceId);

  const recordings = useTranscriptsStore(
    (s) => s.byNote[transcriptKey(workspaceId, note.id)]?.recordings.length ?? 0,
  );
  const recordingHere = useRecorderStore(
    (s) => s.phase !== "idle" && s.workspaceId === workspaceId && s.noteId === note.id,
  );
  const [transcriptOpen, setTranscriptOpen] = useState<boolean | null>(null);
  useEffect(() => {
    void loadTranscript(workspaceId, note.id);
  }, [workspaceId, note.id]);
  const [transcriptJump, setTranscriptJump] = useState<TranscriptJump>();
  const jumpToTranscript = useCallback((jump: TranscriptJump) => {
    setTranscriptJump(jump);
    setTranscriptOpen(true);
  }, []);
  const showTranscript = transcriptOpen ?? (recordings > 0 || recordingHere);
  const voicePrint = useVoicePrintAvailable();
  const asking =
    useTranscriptsStore((s) => {
      const latest = s.byNote[transcriptKey(workspaceId, note.id)]?.recordings.at(-1);
      return latest !== undefined && asksSpeakerCount(latest, voicePrint);
    }) && !recordingHere;
  useEffect(() => {
    if (asking) setTranscriptOpen((open) => (open === false ? true : open));
  }, [asking]);

  const titleInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!note.title && isEmptyDoc(note.doc)) titleInput.current?.focus();
  }, [note]);

  const tabTitleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nameTab = useCallback(() => {
    if (tabTitleTimer.current) clearTimeout(tabTitleTimer.current);
    tabTitleTimer.current = null;
    useTabsStore.getState().setProcessTitle(workspaceId, tabId, title.current.trim() || null);
  }, [workspaceId, tabId]);
  useEffect(() => {
    nameTab();
    return () => {
      if (tabTitleTimer.current) clearTimeout(tabTitleTimer.current);
    };
  }, [nameTab]);

  const saving = useNoteSaving(workspaceId, note, locationKey);
  const { saveState, documentBase, schedule, flush, discard } = saving;

  const urls = useMemo(() => new NoteAssetUrls(workspaceId, note.id), [workspaceId, note.id]);
  useEffect(() => () => urls.dispose(), [urls]);

  const editorRef = useRef<Editor | null>(null);
  const { insertAssets, dropFiles } = useNoteAssets({
    workspaceId,
    noteId: note.id,
    editorRef,
    rootPath: workspace?.rootPath ?? "",
  });

  const host = useMemo<NoteHost>(
    () => ({
      assetUrl: (src, version) => urls.get(src, version),
      readText: (src) => urls.text(src),
      saveSketch: (sketch) => notesApi.saveSketch(workspaceId, note.id, sketch),
      openAsset: (src) => void notesApi.openAsset(workspaceId, note.id, src),
      revealAsset: (src) => void notesApi.revealAsset(workspaceId, note.id, src),
      openWorkspaceFile: (path) => {
        const root = workspace?.rootPath;
        if (!root) return;
        openEditorTab(workspaceId, { workspaceId, filePath: workspaceFilePath(root, path) });
      },
      language: () => i18next.language || "en",
    }),
    [urls, workspaceId, note.id, workspace?.rootPath],
  );

  const editor = useEditor(
    {
      extensions: noteExtensions(host, {
        placeholder: t("editor.placeholder"),
        pickFiles: async () => {
          const paths = await notesApi.pickFiles(false);
          if (paths.length) await insertAssets(null, { paths, images: [] });
        },
        pickImages: async () => {
          const imagePaths = await notesApi.pickFiles(true);
          if (imagePaths.length) await insertAssets(null, { paths: [], images: [], imagePaths });
        },
      }),
      content: note.doc as never,
      immediatelyRender: true,
      onUpdate: ({ editor: e, transaction }) => {
        const doc = e.getJSON() as DocNode;
        if (!transaction.getMeta(NOTE_FROM_STORE))
          schedule({ doc, baseUpdatedAt: documentBase.updatedAt });
        const next = summaryTaskTimes(doc);
        setTaskTimes((previous) => (sameSummaryTaskTimes(previous, next) ? previous : next));
      },
      editorProps: {
        attributes: { class: "note-body", "data-testid": "note-body" },
        handlePaste: (_view, event) => {
          const files = Array.from(event.clipboardData?.files ?? []);
          if (!files.length) return false;
          const images = files.filter((f) => imageExt(f.type));
          const paths = files
            .filter((f) => !imageExt(f.type))
            .map((f) => window.files.getPathForFile(f))
            .filter(Boolean);
          if (!images.length && !paths.length) return false;
          void insertAssets(null, { paths, images });
          return true;
        },
        handleDrop: (view, event, _slice, moved) => {
          if (moved || !event.dataTransfer) return false;
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
          const task = readTranscriptTask(event.dataTransfer);
          if (task) {
            const shown = editorRef.current;
            if (shown && !shown.isDestroyed) insertTranscriptLine(shown, task, at ?? undefined);
            event.preventDefault();
            return true;
          }
          if (!dropFiles.current(at, event.dataTransfer)) return false;
          event.preventDefault();
          event.stopPropagation();
          return true;
        },
        handleClick: (_view, _pos, event) => {
          const a = (event.target as HTMLElement | null)?.closest?.("a");
          if (!a || !(event.metaKey || event.ctrlKey || a.closest(".note-task-report")))
            return false;
          event.preventDefault();
          const href = a.getAttribute("href") ?? "";
          if (href.startsWith("workspace:"))
            host.openWorkspaceFile(href.slice("workspace:".length));
          else if (/^https?:/.test(href)) window.open(href, "_blank");
          return true;
        },
      },
    },
    [note.id],
  );
  editorRef.current = editor;

  useLayoutEffect(() => {
    if (!editor) return;
    return receiveDocumentEvent((event) => {
      if (editor.isDestroyed) return;
      documentBase.apply(event.updatedAt, () =>
        "blocks" in event
          ? event.blocks.every((card) => applyAnswerCard(editor, card as unknown as DocNode))
          : applyLineReport(editor, event),
      );
    });
  }, [documentBase, editor, receiveDocumentEvent]);

  useNoteDocumentEvents(editorRef, note.id);
  useSpeakerNameSync(editorRef, workspaceId, note.id);

  const typeTitle = (value: string) => {
    title.current = value;
    schedule({ title: value });
    if (tabTitleTimer.current) clearTimeout(tabTitleTimer.current);
    tabTitleTimer.current = setTimeout(nameTab, TAB_TITLE_DELAY_MS);
  };
  const retitle = useRef((_title: string) => {});
  retitle.current = (value) => {
    if (value === title.current) return;
    title.current = value;
    if (titleInput.current) titleInput.current.value = value;
    nameTab();
  };
  useNoteSync(saving, editor, retitle);
  const titleNow = useCallback(() => title.current.trim() || t("panel.untitled"), [t]);

  const remove = async () => {
    const ok = await showConfirmDialog({
      title: t("editor.deleteConfirm.title", { title: titleNow() }),
      description: t("editor.deleteConfirm.description"),
      confirmLabel: t("editor.deleteConfirm.confirm"),
      variant: "destructive",
    });
    if (!ok) return;
    discard();
    dropRecording(workspaceId, note.id);
    try {
      await notesApi.remove(workspaceId, note.id);
    } catch (e) {
      const shown = editorRef.current;
      schedule({
        title: title.current,
        ...(shown && !shown.isDestroyed
          ? { doc: shown.getJSON() as DocNode, baseUpdatedAt: documentBase.updatedAt }
          : {}),
      });
      showToast({
        kind: "error",
        message: t("editor.deleteFailed", { message: e instanceof Error ? e.message : String(e) }),
      });
      return;
    }
    dropTranscript(workspaceId, note.id);
    closeNoteTabs(workspaceId, note.id);
  };

  const { quote, addTask, showTask } = useTranscriptInserts(editor);
  const showSummary = useCallback(
    (recordingId: string) => {
      const e = editorRef.current;
      if (!e || e.isDestroyed) return;
      const origin = summaryOrigin(recordingId);
      let at: number | null = null;
      e.state.doc.forEach((block, offset) => {
        if (at === null && block.attrs.nexusOrigin === origin) at = offset;
      });
      const dom = at === null ? null : e.view.nodeDOM(at);
      if (!(dom instanceof HTMLElement)) {
        showToast({ kind: "info", message: t("summary.notInNote") });
        return;
      }
      dom.scrollIntoView({ block: "start", behavior: "smooth" });
    },
    [t],
  );
  const hideTranscript = useCallback(() => {
    setTranscriptOpen(false);
    setTranscriptJump(undefined);
  }, []);

  const place = { workspaceId, noteId: note.id, tabId };
  return (
    <div
      className="@container/note flex h-full min-h-0 flex-col bg-[var(--surface-island-bg,transparent)]"
      data-testid="note-editor"
    >
      <NoteHeader
        workspaceId={workspaceId}
        noteId={note.id}
        noteTitle={note.title}
        workspaceName={workspace?.name ?? ""}
        rootPath={workspace?.rootPath ?? ""}
        editor={editor}
        titleInput={titleInput}
        saveState={saveState}
        canShowTranscript={!showTranscript && (recordings > 0 || recordingHere)}
        agentOpen={agentOpen}
        setAgentOpen={setAgentOpen}
        setTranscriptOpen={setTranscriptOpen}
        typeTitle={typeTitle}
        nameTab={nameTab}
        titleNow={titleNow}
        flush={flush}
        remove={remove}
      />
      <ConversationChips />
      <NoteSummaryBanners
        editor={editor}
        workspaceId={workspaceId}
        noteId={note.id}
        summaries={summaries}
        flush={flush}
        onShow={showSummary}
      />
      <div className="flex min-h-0 flex-1 flex-col @min-[720px]/note:flex-row">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target only; the editor in it takes the keyboard */}
        <div
          className="note-doc relative min-h-0 min-w-0 flex-1 overflow-y-auto px-7 pt-4"
          {...{ [DND_FILE_SURFACE_ATTR]: "" }}
          onDragOver={(e) => {
            const types = e.dataTransfer.types;
            if (
              types.includes(MIME_FILE) ||
              types.includes("Files") ||
              types.includes(MIME_TRANSCRIPT_LINE)
            )
              e.preventDefault();
          }}
          onDrop={(e) => {
            if (e.defaultPrevented) return;
            const task = readTranscriptTask(e.dataTransfer);
            if (task) {
              e.preventDefault();
              if (editor && !editor.isDestroyed)
                insertTranscriptLine(editor, task, editor.state.doc.content.size);
              return;
            }
            if (dropFiles.current(null, e.dataTransfer)) e.preventDefault();
          }}
        >
          <EditorContent editor={editor} className="h-full" />
          {editor && workspace && (
            <>
              <NoteAnswerCards editor={editor} />
              <NoteSelectionMenu
                editor={editor}
                workspaceId={workspaceId}
                cwd={workspace.rootPath}
                noteId={note.id}
                title={titleNow}
                flush={flush}
              />
            </>
          )}
          {editor && (
            <NoteTaskControls
              editor={editor}
              note={place}
              title={titleNow}
              flush={flush}
              onTranscript={jumpToTranscript}
              canCreateTasks={workspace !== undefined}
            />
          )}
        </div>
        {showTranscript && (
          <TranscriptPanel
            workspaceId={workspaceId}
            noteId={note.id}
            summaries={summaries}
            taskTimes={taskTimes}
            flushNote={flush}
            jump={transcriptJump}
            onQuote={quote}
            onTask={addTask}
            onShowTask={showTask}
            onClose={hideTranscript}
          />
        )}
      </div>
    </div>
  );
}
