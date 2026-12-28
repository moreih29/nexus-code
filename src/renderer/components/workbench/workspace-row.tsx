import { Folder, Server, SquareTerminal, X } from "lucide-react";
import type React from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { cn } from "@/utils/cn";
import type { StatusEntry } from "../../../shared/claude/status";
import { appErrorFailed } from "../../../shared/error/app-error";
import type { GitFacts } from "../../../shared/git/facts";
import { locationLabel, type WorkspaceMeta } from "../../../shared/types/workspace";
import { useIpcAction } from "../../hooks/use-ipc-action";
import { ipcCallResult } from "../../ipc/client";
import { useCardEntries } from "../../services/agent-sessions/use-card-entries";
import { useCodexWorkspaceStatus } from "../../services/agent-sessions/use-codex-status";
import { useEstimatedWorkspaceGlyph } from "../../services/agent-sessions/use-estimated";
import { surfaceError } from "../../services/error-surface/surface-error";
import {
  selectWorkspaceAggregateStatus,
  useClaudeStatusStore,
  WORKSPACE_VISIBLE_STATUSES,
} from "../../state/stores/claude-status";
import type { WorkspaceConnectionStatus } from "../../state/stores/workspaces";
import { IconButton } from "../ui/icon-button";
import { formatSshTooltip } from "../workspace/add-workspace/ssh-helpers";
import { cardGlyph, cardPreview } from "./card-preview";
import { useWorkspaceBranch } from "./use-workspace-branch";
import { WorkspaceCard } from "./workspace-card";
import { WorkspaceMenuContent } from "./workspace-menu";
import { secondaryWorkspaceText } from "./workspace-path-text";
import { useWorkspaceUpdate } from "./workspace-rename";

interface WorkspaceRowProps {
  ws: WorkspaceMeta;
  git: GitFacts | undefined;
  taskIds: readonly string[];
  isActive: boolean;
  isDragSource: boolean;
  rowDragProps: React.HTMLAttributes<HTMLElement>;
  connectionStatus: WorkspaceConnectionStatus;
  onSelectWorkspace: (id: string) => void;
  onTogglePin: (ws: WorkspaceMeta) => void;
  onRemoveWorkspace: (id: string) => void;
}

export function WorkspaceRow({
  ws,
  git,
  taskIds,
  isActive,
  isDragSource,
  rowDragProps,
  connectionStatus,
  onSelectWorkspace,
  onTogglePin,
  onRemoveWorkspace,
}: WorkspaceRowProps) {
  const { t } = useTranslation();
  const isSsh = ws.location.kind === "ssh";
  const isWsl = ws.location.kind === "wsl";
  const Icon = isSsh ? Server : isWsl ? SquareTerminal : Folder;

  const sshLocation = ws.location.kind === "ssh" ? ws.location : null;
  const wslDistro = ws.location.kind === "wsl" ? ws.location.distro : null;
  const secondaryTitle = sshLocation
    ? formatSshTooltip({
        user: sshLocation.user,
        host: sshLocation.host,
        port: sshLocation.port,
        remotePath: sshLocation.remotePath,
      })
    : wslDistro
      ? `${t("wsl.identity", { distro: wslDistro })}\n${ws.rootPath}`
      : ws.rootPath;
  const hostLine = locationLabel(ws.location, { prefix: true });

  const statusSlices = useClaudeStatusStore(
    useShallow((s) => [s.byWorkspace[ws.id], ...taskIds.map((id) => s.byWorkspace[id])]),
  );
  const wsTabs = useMemo(() => mergeStatusSlices(statusSlices), [statusSlices]);
  const aggregate = useMemo(() => {
    if (wsTabs === undefined) return null;
    return selectWorkspaceAggregateStatus(
      { byWorkspace: { [ws.id]: wsTabs } } as Parameters<typeof selectWorkspaceAggregateStatus>[0],
      ws.id,
    );
  }, [wsTabs, ws.id]);

  const glyphStatus =
    aggregate && WORKSPACE_VISIBLE_STATUSES.includes(aggregate.status) ? aggregate.status : null;

  const estimatedStatus = useEstimatedWorkspaceGlyph([ws.id, ...taskIds]);
  const codexStatus = useCodexWorkspaceStatus([ws.id, ...taskIds]);
  const shownGlyph = useMemo(
    () => cardGlyph(glyphStatus, estimatedStatus, codexStatus),
    [glyphStatus, estimatedStatus, codexStatus],
  );

  const entries = useCardEntries(
    [ws.id, ...taskIds],
    useMemo(() => Object.values(wsTabs ?? {}), [wsTabs]),
    glyphStatus,
  );
  const previewMessage = useMemo(() => cardPreview(entries, shownGlyph), [entries, shownGlyph]);

  const branch = useWorkspaceBranch(ws.id, git);

  const pathLine = useMemo(() => secondaryWorkspaceText(ws), [ws]);

  const { run: runResetStatus } = useIpcAction<void>({});
  function resetStatus() {
    const workspaceIds = [ws.id, ...taskIds];
    for (const workspaceId of workspaceIds) {
      useClaudeStatusStore.getState().clearWorkspace(workspaceId);
    }
    runResetStatus(async (signal) => {
      const results = await Promise.all(
        workspaceIds.map((workspaceId) =>
          ipcCallResult("claude", "clearWorkspace", { workspaceId }, { signal }),
        ),
      );
      const failed = results.find((result) => !result.ok);
      if (failed && !failed.ok) {
        const err = appErrorFailed(failed.message);
        surfaceError(err, { surface: "auto" });
        throw err;
      }
    });
  }

  const updateWorkspace = useWorkspaceUpdate(ws);

  const hasStatusToReset = glyphStatus !== null || previewMessage !== null;

  return (
    <WorkspaceCard
      name={ws.name}
      color={ws.color}
      pinned={ws.pinned}
      icon={Icon}
      dot={(isSsh || isWsl) && <ConnectionStatusDot status={connectionStatus} />}
      host={hostLine}
      path={pathLine}
      pathTitle={secondaryTitle}
      branch={branch}
      tasks={taskIds.length}
      attention={glyphStatus}
      glyph={shownGlyph}
      preview={previewMessage}
      selected={isActive}
      onSelect={() => onSelectWorkspace(ws.id)}
      dragging={isDragSource}
      dragProps={rowDragProps}
      className="mx-2"
      editing={{
        update: updateWorkspace,
        onTogglePin: () => onTogglePin(ws),
        renderMenu: (edits) => (
          <WorkspaceMenuContent
            workspace={ws}
            {...edits}
            dismiss={{ disabled: !hasStatusToReset, onSelect: resetStatus }}
          />
        ),
      }}
      removal={
        <IconButton
          label={t("sidebar.remove_workspace", { name: ws.name })}
          size="xs"
          draggable={false}
          onClick={(e) => {
            e.stopPropagation();
            onRemoveWorkspace(ws.id);
          }}
          className={cn(
            "absolute top-2.5 right-2",
            "opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100",
          )}
        >
          <X className="size-3" aria-hidden="true" />
        </IconButton>
      }
    />
  );
}

function ConnectionStatusDot({ status }: { status: WorkspaceConnectionStatus }) {
  const { t } = useTranslation();
  const label =
    status === "unstable" ? t("sidebar.ssh_status_unstable") : t("sidebar.ssh_status", { status });
  const isTransient = status === "connecting" || status === "reconnecting" || status === "unstable";
  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className={cn(
        "size-2 rounded-full ring-1 ring-background",
        connectionStatusClassName(status),
        isTransient && "motion-safe:animate-pulse",
      )}
    />
  );
}

export function connectionStatusClassName(status: WorkspaceConnectionStatus): string {
  switch (status) {
    case "connected":
      return "bg-[var(--color-workspace-connection-connected)]";
    case "connecting":
    case "reconnecting":
      return "bg-[var(--color-workspace-connection-connecting)]";
    case "error":
    case "held-then-expired":
      return "bg-[var(--color-workspace-connection-error)]";
    case "idle":
      return "bg-[var(--color-workspace-connection-idle)]";
    case "unstable":
      return "bg-[var(--state-warning-fg)]";
  }
}

function mergeStatusSlices(
  slices: readonly (Record<string, StatusEntry> | undefined)[],
): Record<string, StatusEntry> | undefined {
  const present = slices.filter((slice) => slice !== undefined);
  if (present.length <= 1) return present[0];
  return Object.assign({}, ...present);
}
