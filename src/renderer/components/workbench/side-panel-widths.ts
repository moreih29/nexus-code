import { LOOK_AREA_ATTR } from "@/services/chat/look-area";
import { useUIStore } from "@/state/stores/ui";

type SidePanel = "sidebar" | "files";

const WORK_AREA_MIN_WIDTH = 240;

function shownWidth(selector: string): number {
  const elements = document.querySelectorAll<HTMLElement>(selector);
  return Math.max(0, ...Array.from(elements, (element) => element.offsetWidth));
}

export function settleSidePanels(panel: SidePanel): { width: number; max: number } {
  const sidebar = shownWidth('[data-side-panel="sidebar"]');
  const files = shownWidth('[data-side-panel="files"]');
  const room = Math.max(0, shownWidth(`[${LOOK_AREA_ATTR}]`) - WORK_AREA_MIN_WIDTH);
  const ui = useUIStore.getState();
  if (sidebar > 0) ui.setSidebarWidth(sidebar);
  if (files > 0) ui.setFilesPanelWidth(files);
  const width = panel === "sidebar" ? sidebar : files;
  return { width, max: width + room };
}
