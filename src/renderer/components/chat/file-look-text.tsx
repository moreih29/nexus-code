import Editor from "@monaco-editor/react";
import type * as Monaco from "monaco-editor";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MAX_READ_BYTES } from "../../../../packages/remote-protocol/src/rpc";
import { fontFamily, typeScale } from "../../../shared/design-tokens";
import { isBinaryProbe } from "../../../shared/fs/binary-detect";
import { MAX_READABLE_FILE_SIZE } from "../../../shared/fs/defaults";
import { toSlashPath } from "../../../shared/fs/drive-path";
import { FS_ERROR } from "../../../shared/fs/errors";
import { isUnder } from "../../../shared/fs/relative-path";
import { useMonacoThemeName } from "../../hooks/use-monaco-theme-name";
import type { LineAt } from "../../services/chat/links";
import { useSharedModel } from "../../services/editor";
import { decodeBytes } from "../../services/editor/encoding/text-encoding";
import { encodingForBytes } from "../../services/editor/model/file-loader";
import { usePeerWorkspaceText } from "../../services/remote/peer-file-live";
import { type PeerText, usePeerText } from "../../services/remote/peer-workspace";
import { useWorkspace } from "../../state/stores/workspaces";
import { fileErrorMessage } from "../../utils/file-error";
import { PreviewFindScope } from "../editor/preview/preview-find";
import { EmptyState } from "../ui/empty-state";
import { useSharedModelAttach } from "../workspace/content/editor-mount/use-shared-model-attach";
import { PreviewPane, useModelSource } from "../workspace/content/editor-view";

export interface PeerFileLookOptions {
  watch: boolean;
  connection: number;
  toolbar: ReactNode;
}

export function DraftLookText({
  file,
  workspaceId,
  path,
  preview,
}: {
  file: File;
  workspaceId: string;
  path: string;
  preview: boolean;
}) {
  const [read, setRead] = useState<PeerText | null>(null);
  useEffect(() => {
    if (file.size > MAX_READABLE_FILE_SIZE) {
      setRead({ kind: "too_large" });
      return;
    }
    let live = true;
    void file.arrayBuffer().then(
      (buffer) => {
        if (!live) return;
        const bytes = new Uint8Array(buffer);
        const utf16 =
          (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
        setRead(
          !utf16 && isBinaryProbe(bytes)
            ? { kind: "binary" }
            : { kind: "text", text: decodeBytes(bytes, encodingForBytes(bytes)) },
        );
      },
      () => {
        if (live) setRead({ kind: "failed" });
      },
    );
    return () => {
      live = false;
    };
  }, [file]);
  return (
    <PeerTextBody workspaceId={workspaceId} path={path} preview={preview} root="" read={read} />
  );
}

export function PeerLookText({
  workspaceId,
  path,
  preview,
  root,
  at,
}: {
  workspaceId: string;
  path: string;
  preview: boolean;
  root: string;
  at?: LineAt;
}) {
  const read = usePeerText(workspaceId, path);
  return <PeerTextBody {...{ workspaceId, path, preview, root, at, read }} />;
}

export function PeerWorkspaceLookText({
  watch,
  connection,
  ...file
}: Pick<PeerFileLookOptions, "watch" | "connection"> & Parameters<typeof PeerLookText>[0]) {
  const read = usePeerWorkspaceText(file.workspaceId, file.path, watch, connection);
  return <PeerTextBody {...file} read={read} />;
}

function PeerTextBody({
  workspaceId,
  path,
  preview,
  root,
  at,
  read,
}: Parameters<typeof PeerLookText>[0] & { read: PeerText | null }) {
  const { t } = useTranslation();
  if (read === null)
    return <EmptyState title={t("editor.loading")} tone="status" className="h-full" />;
  if (read.kind === "binary") {
    return <EmptyState title={t("editor.binary_file")} tone="status" className="h-full" />;
  }
  if (read.kind !== "text") {
    const message =
      read.kind === "failed" && read.reason === "not-found"
        ? t("peerWorkspace.missingFile")
        : read.kind === "failed" && read.reason === "unsupported"
          ? t("peerWorkspace.updateNeeded")
          : read.kind === "failed" && read.reason === "unavailable"
            ? t("peerWorkspace.connectionUnavailable")
            : fileErrorMessage(
                read.kind === "too_large" ? FS_ERROR.TOO_LARGE : "OTHER",
                MAX_READABLE_FILE_SIZE / (1024 * 1024),
              );
    return <EmptyState title={message} tone="status" className="h-full" />;
  }
  if (read.truncated) {
    let outsidePreview = false;
    if (at?.line !== undefined) {
      const lines = read.text.split(/\r\n?|\n/);
      outsidePreview = at.line > lines.length || (at.line === lines.length && lines.at(-1) === "");
    }
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div
          role="status"
          className="shrink-0 border-b border-border px-2 py-1 text-app-ui-sm text-[var(--state-warning-fg)]"
        >
          {outsidePreview
            ? t("peerWorkspace.textPrefixOutsideLine")
            : t("peerWorkspace.textPrefix", { size: MAX_READ_BYTES / 1024 })}
        </div>
        <div className="min-h-0 flex-1">
          <PeerSource path={path} text={read.text} at={outsidePreview ? undefined : at} />
        </div>
      </div>
    );
  }
  if (preview) {
    return (
      <PreviewFindScope className="h-full">
        <PreviewPane
          filePath={toSlashPath(path)}
          workspaceId={workspaceId}
          workspaceRootAbsPath={toSlashPath(root)}
          source={read.text}
        />
      </PreviewFindScope>
    );
  }
  return <PeerSource path={path} text={read.text} at={at} />;
}

function PeerSource({ path, text, at }: { path: string; text: string; at?: LineAt }) {
  const theme = useMonacoThemeName();
  const [id] = useState(() => ++nextPeerSource);
  const [editor, setEditor] = useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const line = at?.line;
  const column = at?.column;
  useEffect(() => {
    if (editor) revealAt(editor, line, column);
  }, [editor, line, column]);
  return (
    <Editor
      height="100%"
      path={`nexus-peer-look:///${id}/${toSlashPath(path).split("/").map(encodeURIComponent).join("/")}`}
      saveViewState={false}
      value={text}
      theme={theme}
      options={sourceOptions}
      onMount={setEditor}
    />
  );
}

let nextPeerSource = 0;

export function LookText({
  workspaceId,
  path,
  preview,
  at,
}: {
  workspaceId: string;
  path: string;
  preview: boolean;
  at?: LineAt;
}) {
  const { t } = useTranslation();
  const location = useWorkspace(workspaceId, (w) => w?.location);
  const root = location
    ? location.kind === "local"
      ? location.rootPath
      : location.remotePath
    : "";
  const rootPath = useWorkspace(workspaceId, (w) => w?.rootPath ?? "");
  const inside = isUnder(path, root);
  const { model, phase, errorCode } = useSharedModel({
    workspaceId,
    filePath: path,
    origin: inside ? "workspace" : "external",
  });
  const source = useModelSource(preview ? (model ?? null) : null);

  if (phase === "loading" || (phase === "ready" && !model)) {
    return <EmptyState title={t("editor.loading")} tone="status" className="h-full" />;
  }
  if (phase === "binary") {
    return <EmptyState title={t("editor.binary_file")} tone="status" className="h-full" />;
  }
  if (phase === "error") {
    return (
      <EmptyState
        title={fileErrorMessage(errorCode ?? "OTHER", MAX_READABLE_FILE_SIZE / (1024 * 1024))}
        tone="status"
        className="h-full"
      />
    );
  }
  if (preview) {
    return (
      <PreviewFindScope className="h-full">
        <PreviewPane
          filePath={path}
          workspaceId={workspaceId}
          workspaceRootAbsPath={rootPath}
          source={source}
        />
      </PreviewFindScope>
    );
  }
  return <LookSource model={model ?? null} at={at} />;
}

const sourceOptions = {
  readOnly: true,
  domReadOnly: true,
  minimap: { enabled: false },
  fontSize: typeScale.codeBody.fontSize,
  fontFamily: fontFamily.monoBody,
  scrollBeyondLastLine: false,
  automaticLayout: true,
  renderLineHighlight: "none",
} satisfies Monaco.editor.IStandaloneEditorConstructionOptions;

function LookSource({ model, at }: { model: Monaco.editor.ITextModel | null; at?: LineAt }) {
  const theme = useMonacoThemeName();
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const [editor, setEditor] = useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const { attach, rememberAsTemporary } = useSharedModelAttach({
    editorRef,
    model,
    readOnly: true,
  });
  const line = at?.line;
  const column = at?.column;
  useEffect(() => {
    if (editor && model) revealAt(editor, line, column);
  }, [editor, model, line, column]);
  return (
    <Editor
      height="100%"
      keepCurrentModel
      saveViewState={false}
      theme={theme}
      options={sourceOptions}
      onMount={(mounted) => {
        editorRef.current = mounted;
        mounted.onDidDispose(() => {
          if (editorRef.current === mounted) editorRef.current = null;
          setEditor((now) => (now === mounted ? null : now));
        });
        rememberAsTemporary(mounted);
        attach(mounted);
        setEditor(mounted);
      }}
    />
  );
}

export function revealAt(
  editor: Pick<
    Monaco.editor.IStandaloneCodeEditor,
    "getModel" | "setSelection" | "revealLineInCenter"
  >,
  line: number | undefined,
  column: number | undefined,
): void {
  const shown = editor.getModel();
  if (!line || !shown || line > shown.getLineCount()) return;
  editor.setSelection({
    startLineNumber: line,
    startColumn: column ?? 1,
    endLineNumber: line,
    endColumn: column ?? shown.getLineMaxColumn(line),
  });
  editor.revealLineInCenter(line);
}
