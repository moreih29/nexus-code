import React, { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import { appErrorFailed } from "../../../shared/error/app-error";
import type { WorkspaceMeta } from "../../../shared/types/workspace";
import { useIpcAction } from "../../hooks/use-ipc-action";
import { ipcCallResult } from "../../ipc/client";
import { useGitFacts } from "../../services/agent-sessions/use-family";
import { surfaceError } from "../../services/error-surface/surface-error";
import { SIDEBAR_WIDTH_MIN, useUIStore } from "../../state/stores/ui";
import {
  rootWorkspaceId,
  useWorkspacesStore,
  visibleWorkspaces,
} from "../../state/stores/workspaces";
import { RowDropSlot } from "./dnd/row-drop-slot";
import { buildSlotsForGroup, type SlotInfo, useWorkspaceRowDnd } from "./dnd/use-workspace-row-dnd";
import { SidebarResizeHandle } from "./sidebar-resize-handle";

import { WorkspaceRow } from "./workspace-row";

const NO_TASKS: readonly string[] = [];

interface SidebarProps {
  shown: boolean;
  workspaces: WorkspaceMeta[];
  peerSection?: React.ReactNode;
  activeWorkspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  onAddWorkspace: () => void;
  onRemoveWorkspace: (id: string) => void;
}

export const Sidebar = memo(function Sidebar({
  shown,
  workspaces: allWorkspaces,
  peerSection,
  activeWorkspaceId,
  onSelectWorkspace,
  onAddWorkspace,
  onRemoveWorkspace,
}: SidebarProps) {
  const { t } = useTranslation();
  const sidebarWidth = useUIStore((s) => s.sidebarWidth);
  const connectionStatusByWorkspaceId = useWorkspacesStore((s) => s.connectionStatusByWorkspaceId);
  const workspaces = useMemo(() => visibleWorkspaces(allWorkspaces), [allWorkspaces]);
  const git = useGitFacts(
    workspaces.map(({ id }) => id),
    shown,
  );
  const taskIdsByParent = useMemo(() => groupTaskIds(allWorkspaces), [allWorkspaces]);
  const activeRowId = activeWorkspaceId && rootWorkspaceId(allWorkspaces, activeWorkspaceId);

  const { run: runPinToggle } = useIpcAction<WorkspaceMeta>({
    onSuccess: () => {},
  });

  function togglePin(ws: WorkspaceMeta) {
    runPinToggle(async (signal) => {
      const result = await ipcCallResult(
        "workspace",
        "update",
        { id: ws.id, pinned: !ws.pinned },
        { signal },
      );
      if (!result.ok) {
        const err = appErrorFailed(result.message);
        surfaceError(err, { surface: "auto" });
        throw err;
      }
      return result.value;
    });
  }

  const { run: runReorder } = useIpcAction<WorkspaceMeta>({});

  function handleReorder(args: {
    id: string;
    beforeId?: string;
    afterId?: string;
    targetGroup: "pinned" | "unpinned";
  }) {
    runReorder(async (signal) => {
      const result = await ipcCallResult("workspace", "reorder", args, { signal });
      if (!result.ok) {
        const err = appErrorFailed(result.message);
        surfaceError(err, { surface: "auto" });
        throw err;
      }
      return result.value;
    });
  }

  const { dragSourceId, activeSlotKey, getRowDragSourceProps, getSlotDropProps, isSlotSuppressed } =
    useWorkspaceRowDnd({
      workspaces,
      onReorder: handleReorder,
    });

  const isDragging = dragSourceId !== null;

  const { pinnedGroup, unpinnedGroup } = splitWorkspaceGroups(workspaces);
  const hasBothGroups = pinnedGroup.length > 0 && unpinnedGroup.length > 0;
  const showLabels = hasBothGroups && sidebarWidth >= 200;

  const pinnedSlots = buildSlotsForGroup(pinnedGroup, "pinned");
  const unpinnedSlots = buildSlotsForGroup(unpinnedGroup, "unpinned");

  function renderSlot(slot: SlotInfo) {
    if (isSlotSuppressed(slot)) return null;
    return (
      <RowDropSlot
        key={slot.key}
        slot={slot}
        active={activeSlotKey === slot.key}
        isDragging={isDragging}
        dropProps={getSlotDropProps(slot)}
      />
    );
  }

  function renderRows(group: typeof pinnedGroup, slots: SlotInfo[]) {
    if (group.length === 0) return null;
    return (
      <>
        {renderSlot(slots[0])}
        {group.map((ws, i) => (
          <React.Fragment key={ws.id}>
            <WorkspaceRow
              ws={ws}
              git={git.get(ws.id)}
              taskIds={taskIdsByParent.get(ws.id) ?? NO_TASKS}
              isActive={ws.id === activeRowId}
              isDragSource={dragSourceId === ws.id}
              rowDragProps={getRowDragSourceProps(ws.id, ws.pinned)}
              connectionStatus={
                ws.location.kind !== "local"
                  ? (connectionStatusByWorkspaceId[ws.id] ?? "idle")
                  : "idle"
              }
              onSelectWorkspace={onSelectWorkspace}
              onTogglePin={togglePin}
              onRemoveWorkspace={onRemoveWorkspace}
            />
            {renderSlot(slots[i + 1])}
          </React.Fragment>
        ))}
      </>
    );
  }

  return (
    <aside
      data-side-panel="sidebar"
      className="relative flex flex-col"
      style={{ width: sidebarWidth, minWidth: SIDEBAR_WIDTH_MIN }}
    >
      <div className="relative flex flex-col flex-1 min-h-0 island-surface rounded-(--radius-island) overflow-hidden">
        {workspaces.length === 0 && !peerSection && (
          <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-app-ui-sm text-muted-foreground pointer-events-none">
            <div style={{ whiteSpace: "pre-line" }}>{t("sidebar.no_workspaces")}</div>
          </div>
        )}
        <div className="py-3 flex-1 overflow-y-auto app-scrollbar">
          {showLabels && pinnedGroup.length > 0 && (
            <div className="text-app-label text-muted-foreground uppercase px-4 py-1">
              {t("sidebar.pinned")}
            </div>
          )}
          {renderRows(pinnedGroup, pinnedSlots)}

          {hasBothGroups && (
            <div
              className={cn(
                "mt-2",
                showLabels && "text-app-label text-muted-foreground uppercase px-4 py-1",
              )}
            >
              {showLabels ? t("sidebar.recent") : null}
            </div>
          )}

          {renderRows(unpinnedGroup, unpinnedSlots)}
          {peerSection}
        </div>

        <div className="py-2">
          <button
            type="button"
            onClick={onAddWorkspace}
            className={cn(
              "block w-[calc(100%-16px)] mx-2 px-4 py-2 rounded-(--radius-control)",
              "text-left cursor-pointer select-none font-sans transition-colors",
              "text-app-body text-muted-foreground bg-transparent",
              "hover:bg-[var(--state-hover-bg)] hover:text-foreground",
            )}
            aria-label={t("sidebar.add_workspace")}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span aria-hidden="true">+</span>
              <span className="truncate">{t("sidebar.add_workspace")}</span>
            </span>
          </button>
        </div>
      </div>
      <SidebarResizeHandle />
    </aside>
  );
});

function groupTaskIds(workspaces: readonly WorkspaceMeta[]): Map<string, string[]> {
  const byParent = new Map<string, string[]>();
  for (const workspace of workspaces) {
    const parentId = workspace.task?.parentId;
    if (parentId === undefined) continue;
    const ids = byParent.get(parentId);
    if (ids) ids.push(workspace.id);
    else byParent.set(parentId, [workspace.id]);
  }
  return byParent;
}

function splitWorkspaceGroups(workspaces: WorkspaceMeta[]): {
  pinnedGroup: WorkspaceMeta[];
  unpinnedGroup: WorkspaceMeta[];
} {
  return {
    pinnedGroup: workspaces.filter((w) => w.pinned),
    unpinnedGroup: workspaces.filter((w) => !w.pinned),
  };
}
