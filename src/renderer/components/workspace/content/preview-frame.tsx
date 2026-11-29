import type { ComponentType, ReactNode } from "react";
import { useWorkspace } from "../../../state/stores/workspaces";
import { PreviewFindScope } from "../../editor/preview/preview-find";
import { EditorBreadcrumbs } from "./editor-breadcrumbs";

export const EDITOR_HEADER_CLASS =
  "flex items-center justify-between gap-2 overflow-hidden px-2 py-1 border-b border-[var(--surface-island-border)]";

export const HEADER_CHIP_CLASS =
  "shrink-0 whitespace-nowrap text-app-ui-sm tabular-nums text-muted-foreground px-1 select-none";

export interface PreviewFileProps {
  filePath: string;
  workspaceId: string;
  breadcrumbs?: ReactNode;
}

interface PreviewFrameProps extends PreviewFileProps {
  aside?: ReactNode;
  findable?: boolean;
  children: ReactNode;
}

export function PreviewFrame({
  filePath,
  workspaceId,
  breadcrumbs,
  aside,
  findable = false,
  children,
}: PreviewFrameProps) {
  const workspaceRootAbsPath = useWorkspace(workspaceId, (w) => w?.rootPath ?? "");
  return (
    <div className="flex flex-col h-full">
      <div className={EDITOR_HEADER_CLASS}>
        {breadcrumbs ?? (
          <EditorBreadcrumbs filePath={filePath} workspaceRootAbsPath={workspaceRootAbsPath} />
        )}
        {aside}
      </div>
      {findable ? (
        <PreviewFindScope className="flex-1 min-h-0">{children}</PreviewFindScope>
      ) : (
        <div className="flex-1 min-h-0 flex">{children}</div>
      )}
    </div>
  );
}

interface DocumentEditorViewProps extends PreviewFileProps {
  preview: ComponentType<{ workspaceId: string; filePath: string }>;
}

export function DocumentEditorView({ preview: Preview, ...file }: DocumentEditorViewProps) {
  return (
    <PreviewFrame {...file} findable>
      <Preview workspaceId={file.workspaceId} filePath={file.filePath} />
    </PreviewFrame>
  );
}
