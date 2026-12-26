import { GitCompareArrows } from "lucide-react";
import { type ReactNode, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChatFiles, useFilePicture } from "../../services/chat/chat-files";
import { imageSrc } from "../../services/chat/image-look";
import type { LineAt } from "../../services/chat/links";
import { isDocxFile } from "../../services/editor/preview/docx";
import { isFontFile } from "../../services/editor/preview/font";
import { mediaKindFor } from "../../services/editor/preview/media";
import { isPdfFile } from "../../services/editor/preview/pdf";
import { isPresentationFile } from "../../services/editor/preview/pptx";
import {
  defaultViewMode,
  isImageFile,
  isPreviewable,
  type ViewMode,
} from "../../services/editor/preview/previewable";
import { isSpreadsheetFile } from "../../services/editor/preview/spreadsheet";
import { usePeerWorkspaceRevision } from "../../services/remote/peer-file-live";
import { PeerWatching, peerOf } from "../../services/remote/peer-workspace";
import { usePreviewDefaultsStore } from "../../state/stores/preview-defaults";
import { cn } from "../../utils/cn";
import { fileErrorMessage } from "../../utils/file-error";
import { DocxPreview } from "../editor/preview/docx-preview";
import { ImagePreview } from "../editor/preview/image-preview";
import { PptxPreview } from "../editor/preview/pptx-preview";
import { usePreviewDraft } from "../editor/preview/preview-draft";
import { SpreadsheetPreview } from "../editor/preview/spreadsheet-preview";
import { PeerPreviewVersion } from "../editor/preview/use-file-version";
import { ViewModeToggle } from "../editor/preview/view-mode-toggle";
import { EmptyState } from "../ui/empty-state";
import { IconButton } from "../ui/icon-button";
import { FontEditorView } from "../workspace/content/font-editor-view";
import { MediaEditorView } from "../workspace/content/media-editor-view";
import { PdfEditorView } from "../workspace/content/pdf-editor-view";
import { DocumentEditorView } from "../workspace/content/preview-frame";
import {
  DraftLookText,
  LookText,
  type PeerFileLookOptions,
  PeerLookText,
  PeerWorkspaceLookText,
} from "./file-look-text";
import { LookDiff, PeerLookDiff } from "./look-diff";

export interface FileLookOptions {
  at?: LineAt;
  before?: string | null;
  mode?: ViewMode;
  compare?: boolean;
}

export function useFileLookView(path: string, options: FileLookOptions) {
  const defaults = usePreviewDefaultsStore((s) => s.byFormat);
  const { at, before } = options;
  const changed = before !== undefined;
  const firstMode = options.mode ?? (at?.line ? "raw" : defaultViewMode(path, defaults));
  const firstDiff = changed && (options.compare ?? !at?.line);
  const [mode, setMode] = useState<ViewMode>(firstMode);
  const [diff, setDiff] = useState(firstDiff);
  const selection = JSON.stringify([
    path,
    at?.line,
    at?.column,
    options.mode,
    options.compare,
    changed,
  ]);
  const [viewFor, setViewFor] = useState(selection);
  if (viewFor !== selection) {
    setViewFor(selection);
    setMode(firstMode);
    setDiff(firstDiff);
  }
  return { changed, mode, showDiff: diff && changed, setMode, setDiff };
}

export function FileLookControls({
  path,
  view,
  onModeChange = view.setMode,
  onCompareChange = view.setDiff,
}: {
  path: string;
  view: ReturnType<typeof useFileLookView>;
  onModeChange?: (mode: ViewMode) => void;
  onCompareChange?: (compare: boolean) => void;
}) {
  const { t } = useTranslation();
  const support = isPreviewable(path);
  return (
    <>
      {view.changed && (
        <IconButton
          label={t("chat.look.changes")}
          className={cn(view.showDiff && "bg-[var(--state-active-bg)] text-foreground")}
          onClick={() => onCompareChange(!view.showDiff)}
          aria-pressed={view.showDiff}
          data-testid="chat-quick-look-diff"
        >
          <GitCompareArrows className="size-3.5" />
        </IconButton>
      )}
      {!view.showDiff && isText(path) && support !== "none" && (
        <ViewModeToggle
          mode={view.mode}
          onChange={onModeChange}
          disabled={support === "mdx-disabled"}
          disabledReason={support === "mdx-disabled" ? t("editor.mdx_disabled") : undefined}
        />
      )}
    </>
  );
}

export function FileLookBody({
  workspaceId,
  path,
  root,
  at,
  before,
  view,
  peerFile,
}: {
  workspaceId: string;
  path: string;
  root: string;
  at?: LineAt;
  before?: string | null;
  view: ReturnType<typeof useFileLookView>;
  peerFile?: PeerFileLookOptions;
}) {
  const { t } = useTranslation();
  const peer = peerOf(workspaceId) !== null;
  const chatFiles = useChatFiles();
  const watching = useContext(PeerWatching);
  const draft = usePreviewDraft();
  if (!draft && peer && !peerFile && chatFiles?.epoch === null) {
    return (
      <EmptyState
        title={
          isImageFile(path) && !view.showDiff
            ? t("imagePreview.load_failed")
            : fileErrorMessage("OTHER")
        }
        tone="status"
        className="h-full"
      />
    );
  }
  const key = peer ? JSON.stringify([workspaceId, path, chatFiles?.connection]) : path;
  if (view.showDiff) {
    return peer ? (
      <PeerLookDiff key={key} workspaceId={workspaceId} path={path} before={before ?? null} />
    ) : (
      <LookDiff key={key} workspaceId={workspaceId} path={path} before={before ?? null} />
    );
  }
  if (peer && peerFile) {
    return (
      <PeerWorkspaceLook
        key={JSON.stringify([workspaceId, path])}
        workspaceId={workspaceId}
        path={path}
        root={root}
        preview={isPreviewable(path) === "supported" && view.mode === "preview"}
        at={at}
        peerFile={peerFile}
      />
    );
  }
  return (
    <LookBody
      key={key}
      workspaceId={workspaceId}
      path={path}
      root={root}
      preview={isPreviewable(path) === "supported" && view.mode === "preview"}
      at={at}
      peerImage={
        peer && chatFiles?.connection != null
          ? { watch: watching, connection: chatFiles.connection }
          : undefined
      }
    />
  );
}

function isText(path: string): boolean {
  return !(
    isImageFile(path) ||
    mediaKindFor(path) ||
    isFontFile(path) ||
    isPdfFile(path) ||
    isSpreadsheetFile(path) ||
    isDocxFile(path) ||
    isPresentationFile(path)
  );
}

function PeerWorkspaceLook({
  workspaceId,
  path,
  root,
  preview,
  at,
  peerFile,
}: {
  workspaceId: string;
  path: string;
  root: string;
  preview: boolean;
  at?: LineAt;
  peerFile: PeerFileLookOptions;
}) {
  const { watch, connection, toolbar } = peerFile;
  const text = isText(path);
  const image = isImageFile(path);
  const revision = usePeerWorkspaceRevision(
    workspaceId,
    path,
    watch && !text && !image,
    connection,
  );

  if (!text) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {image && <div className={FILE_LOOK_TOOLBAR_CLASS}>{toolbar}</div>}
        <div className="min-h-0 flex-1">
          <PeerPreviewVersion.Provider value={revision}>
            <LookBody
              workspaceId={workspaceId}
              path={path}
              root={root}
              preview={false}
              toolbar={toolbar}
              peerImage={peerFile}
            />
          </PeerPreviewVersion.Provider>
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={FILE_LOOK_TOOLBAR_CLASS}>{toolbar}</div>
      <div className="min-h-0 flex-1">
        <PeerWorkspaceLookText
          workspaceId={workspaceId}
          path={path}
          root={root}
          preview={preview}
          at={at}
          watch={watch}
          connection={connection}
        />
      </div>
    </div>
  );
}

const FILE_LOOK_TOOLBAR_CLASS =
  "flex shrink-0 items-center justify-between gap-2 border-b border-[var(--surface-island-border)] px-2 py-1";

function PeerLookImage({
  workspaceId,
  path,
  peerImage,
}: {
  workspaceId: string;
  path: string;
  peerImage: { watch: boolean; connection: number };
}) {
  const files = useChatFiles();
  const { image: picture, failed } = useFilePicture(files, path);
  const thumbnail = files?.knownPicture?.(path, "thumbnail");
  const placeholder = useMemo(() => {
    const shown = picture ?? thumbnail;
    return shown ? imageSrc(shown) : undefined;
  }, [picture, thumbnail]);
  const [detail, setDetail] = useState(false);
  const needsDetail = useMemo(
    () =>
      picture?.reduced && placeholder
        ? { src: placeholder, ask: () => setDetail(true) }
        : undefined,
    [picture, placeholder],
  );
  return (
    <ImagePreview
      workspaceId={workspaceId}
      filePath={path}
      peerFile={peerImage}
      placeholder={placeholder}
      original={!files || failed || detail}
      needsDetail={needsDetail}
      fill
    />
  );
}

function LookBody({
  workspaceId,
  path,
  preview,
  at,
  toolbar,
  peerImage,
  root,
}: {
  workspaceId: string;
  peerImage?: { watch: boolean; connection: number };
  toolbar?: ReactNode;
  path: string;
  preview: boolean;
  root: string;
  at?: LineAt;
}) {
  const draft = usePreviewDraft()?.file;
  if (isImageFile(path) || (draft && /\.svg$/i.test(path))) {
    return (
      <div className="flex h-full">
        {peerImage && !draft ? (
          <PeerLookImage workspaceId={workspaceId} path={path} peerImage={peerImage} />
        ) : (
          <ImagePreview workspaceId={workspaceId} filePath={path} peerFile={peerImage} fill />
        )}
      </div>
    );
  }
  const media = mediaKindFor(path);
  if (media)
    return (
      <MediaEditorView
        breadcrumbs={toolbar}
        filePath={path}
        workspaceId={workspaceId}
        kind={media}
      />
    );
  if (isFontFile(path))
    return <FontEditorView breadcrumbs={toolbar} filePath={path} workspaceId={workspaceId} />;
  if (isPdfFile(path))
    return <PdfEditorView breadcrumbs={toolbar} filePath={path} workspaceId={workspaceId} />;
  if (isSpreadsheetFile(path)) {
    return (
      <DocumentEditorView
        preview={SpreadsheetPreview}
        breadcrumbs={toolbar}
        filePath={path}
        workspaceId={workspaceId}
      />
    );
  }
  if (isDocxFile(path))
    return (
      <DocumentEditorView
        preview={DocxPreview}
        breadcrumbs={toolbar}
        filePath={path}
        workspaceId={workspaceId}
      />
    );
  if (isPresentationFile(path))
    return (
      <DocumentEditorView
        preview={PptxPreview}
        breadcrumbs={toolbar}
        filePath={path}
        workspaceId={workspaceId}
      />
    );
  if (draft) {
    return <DraftLookText file={draft} workspaceId={workspaceId} path={path} preview={preview} />;
  }
  if (peerOf(workspaceId)) {
    return (
      <PeerLookText workspaceId={workspaceId} path={path} preview={preview} root={root} at={at} />
    );
  }
  return <LookText workspaceId={workspaceId} path={path} preview={preview} at={at} />;
}
