import { FontPreview } from "../../editor/preview/font-preview";
import { type PreviewFileProps, PreviewFrame } from "./preview-frame";

export function FontEditorView(file: PreviewFileProps) {
  return (
    <PreviewFrame {...file}>
      <FontPreview workspaceId={file.workspaceId} filePath={file.filePath} />
    </PreviewFrame>
  );
}
