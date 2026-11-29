import { useState } from "react";
import { type MediaKind, mediaDuration } from "../../../services/editor/preview/media";
import { type MediaInfo, MediaPreview } from "../../editor/preview/media-preview";
import { HEADER_CHIP_CLASS, type PreviewFileProps, PreviewFrame } from "./preview-frame";

interface MediaEditorViewProps extends PreviewFileProps {
  tabId?: string | undefined;
  kind: MediaKind;
}

export function MediaEditorView({ tabId, kind, ...file }: MediaEditorViewProps) {
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const label = info && mediaLabel(info);

  return (
    <PreviewFrame {...file} aside={label && <span className={HEADER_CHIP_CLASS}>{label}</span>}>
      <MediaPreview
        workspaceId={file.workspaceId}
        tabId={tabId}
        filePath={file.filePath}
        kind={kind}
        onInfo={setInfo}
      />
    </PreviewFrame>
  );
}

function mediaLabel(info: MediaInfo): string {
  const parts: string[] = [];
  if (info.width > 0 && info.height > 0) parts.push(`${info.width} × ${info.height}`);
  if (Number.isFinite(info.duration)) parts.push(mediaDuration(info.duration));
  return parts.join(" · ");
}
