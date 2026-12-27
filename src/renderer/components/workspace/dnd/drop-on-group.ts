import { requestTabFocus } from "@/services/tab-focus";
import { moveTabToZone, openFilesAtZone } from "@/state/operations";
import type { DropZone } from "../../../types/workbench-dnd";
import type { ParsedDragPayload } from "../../../utils/workbench-dnd-payload";

export function dropOnGroup(
  workspaceId: string,
  dropped: ParsedDragPayload,
  target: { groupId: string; zone: DropZone; index?: number },
): void {
  if (dropped.payload.workspaceId !== workspaceId) return;
  if (dropped.kind === "file") {
    openFilesAtZone(workspaceId, dropped.payload.filePaths, target);
    return;
  }
  const moved = moveTabToZone(workspaceId, dropped.payload.tabId, target);
  if (moved) requestTabFocus(moved.tabId);
}

export function staysInside(e: DragEvent, element: HTMLElement): boolean {
  return e.relatedTarget !== null && element.contains(e.relatedTarget as Node);
}
