import { useTranslation } from "react-i18next";
import {
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  useUIStore,
} from "../../state/stores/ui";
import { ResizeHandle } from "../ui/resize-handle";
import { settleSidePanels } from "./side-panel-widths";

export function SidebarResizeHandle() {
  const { t } = useTranslation();
  const sidebarWidth = useUIStore((s) => s.sidebarWidth);

  return (
    <ResizeHandle
      value={sidebarWidth}
      min={SIDEBAR_WIDTH_MIN}
      max={SIDEBAR_WIDTH_MAX}
      ariaLabel={t("resize.sidebar")}
      settle={() => settleSidePanels("sidebar")}
      onResize={(width, persist) => useUIStore.getState().setSidebarWidth(width, persist)}
      onReset={() => useUIStore.getState().setSidebarWidth(SIDEBAR_WIDTH_DEFAULT, true)}
    />
  );
}
