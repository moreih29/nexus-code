import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { revealEditorAt } from "@/services/editor/tabs";
import { useWorkspace } from "@/state/stores/workspaces";
import type { SearchRange } from "../../../../shared/search/types";
import { usePanelViewOptionsStore, useViewOptions } from "../../../state/stores/panel-view-options";
import { SearchPanelView } from "./panel-view";
import { searchErrorText } from "./search-error-text";

export function SearchPanel({
  workspaceId,
  focusRequest,
}: {
  workspaceId: string;
  focusRequest?: number;
}) {
  const { t } = useTranslation("files");
  const rootPath = useWorkspace(workspaceId)?.rootPath ?? "";
  const loadViewOptions = usePanelViewOptionsStore((s) => s.loadViewOptions);
  const setViewMode = usePanelViewOptionsStore((s) => s.setViewMode);
  const { viewMode } = useViewOptions("search", workspaceId);

  useEffect(() => {
    loadViewOptions("search", workspaceId);
  }, [workspaceId, loadViewOptions]);

  const openMatch = useCallback(
    (relPath: string, range: SearchRange) => {
      const filePath = rootPath.endsWith("/") ? `${rootPath}${relPath}` : `${rootPath}/${relPath}`;
      revealEditorAt(
        { workspaceId, filePath },
        {
          selection: {
            startLineNumber: range.line + 1,
            startColumn: range.startCol + 1,
            endLineNumber: range.line + 1,
            endColumn: range.endCol + 1,
          },
        },
      );
    },
    [rootPath, workspaceId],
  );

  return (
    <SearchPanelView
      searchId={workspaceId}
      errorText={(session) => searchErrorText(session.errorMessage, t)}
      viewMode={viewMode}
      onViewModeChange={(next) => setViewMode("search", workspaceId, next)}
      onOpenMatch={openMatch}
      focusRequest={focusRequest}
    />
  );
}
