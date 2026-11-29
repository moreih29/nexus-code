import { Maximize2, Minus, Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { type PdfControls, PdfPreview } from "../../editor/preview/pdf-preview";
import { IconButton } from "../../ui/icon-button";
import { type PreviewFileProps, PreviewFrame } from "./preview-frame";

export function PdfEditorView(file: PreviewFileProps) {
  const [controls, setControls] = useState<PdfControls | null>(null);

  return (
    <PreviewFrame {...file} findable aside={controls && <PdfToolbar controls={controls} />}>
      <PdfPreview
        workspaceId={file.workspaceId}
        filePath={file.filePath}
        onControls={setControls}
      />
    </PreviewFrame>
  );
}

function PdfToolbar({ controls }: { controls: PdfControls }) {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0 items-center gap-1 text-app-ui-sm tabular-nums text-muted-foreground select-none">
      <span className="whitespace-nowrap px-1">
        {controls.page} / {controls.pages}
      </span>
      <IconButton label={t("pdfPreview.zoom_out")} onClick={() => controls.zoom(-1)}>
        <Minus className="size-3.5" />
      </IconButton>
      <span className="w-10 whitespace-nowrap text-center">
        {Math.round(controls.scale * 100)}%
      </span>
      <IconButton label={t("pdfPreview.zoom_in")} onClick={() => controls.zoom(1)}>
        <Plus className="size-3.5" />
      </IconButton>
      <IconButton label={t("pdfPreview.fit_width")} onClick={controls.fitWidth}>
        <Maximize2 className="size-3.5" />
      </IconButton>
    </div>
  );
}
