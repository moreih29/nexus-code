import { Folder, GitBranch, Server, SquareTerminal, X } from "lucide-react";
import type React from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { cn } from "@/utils/cn";
import type { ClaudeStatus, StatusEntry } from "../../../shared/claude/status";
import { appErrorFailed } from "../../../shared/error/app-error";
import { locationLabel, type WorkspaceMeta } from "../../../shared/types/workspace";
import { workspaceColorToken } from "../../../shared/types/workspace-color";
import { cutText } from "../../../shared/util/cut-text";
import { useIpcAction } from "../../hooks/use-ipc-action";
import { ipcCallResult } from "../../ipc/client";
import type { EstimatedGlyph } from "../../services/agent-sessions/model";
import { plainPreview } from "../../services/agent-sessions/preview";
import { useCodexWorkspaceStatus } from "../../services/agent-sessions/use-codex-status";
import { useEstimatedWorkspaceGlyph } from "../../services/agent-sessions/use-estimated";
import { surfaceError } from "../../services/error-surface/surface-error";
import {
  STATUS_PRIORITY,
  selectWorkspaceAggregateStatus,
  useClaudeStatusStore,
  WORKSPACE_VISIBLE_STATUSES,
} from "../../state/stores/claude-status";
import { useGitStore } from "../../state/stores/git/index";
import type { WorkspaceConnectionStatus } from "../../state/stores/workspaces";
import { WorkspaceStatusGlyph } from "../sidebar/workspace-status-glyph";
import { ContextMenuRoot, ContextMenuTrigger } from "../ui/context-menu";
import { IconButton } from "../ui/icon-button";
import { useContextMenuHandoff } from "../ui/use-context-menu-handoff";
import { formatSshTooltip } from "../workspace/add-workspace/ssh-helpers";
import { PinToggle } from "./pin-toggle";
import { WorkspaceMenuContent } from "./workspace-menu";
import { WorkspaceNameInput } from "./workspace-name-input";
import { secondaryWorkspaceText } from "./workspace-path-text";
import { useWorkspaceRename, useWorkspaceUpdate } from "./workspace-rename";

interface WorkspaceRowProps {
  ws: WorkspaceMeta;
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
  const primaryText = ws.name;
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

  const previewMessage = useMemo(
    () => cardPreview(Object.values(wsTabs ?? {}), shownGlyph),
    [wsTabs, shownGlyph],
  );

  const branchName = useGitStore((s) => {
    const session = s.sessions.get(ws.id);
    return session?.branchInfo?.current ?? session?.status?.branch?.current ?? null;
  });

  const pathLine = useMemo(() => secondaryWorkspaceText(ws), [ws]);

  const attentionBorderClass =
    !isActive && glyphStatus === "permissionPending"
      ? "border-l-[var(--state-warning-fg)]"
      : !isActive && glyphStatus === "error"
        ? "border-l-[var(--state-error-fg)]"
        : null;

  const nameEmphasis = glyphStatus === "needsInput";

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
  const handoff = useContextMenuHandoff();
  const rename = useWorkspaceRename(ws, updateWorkspace);

  const colorToken = workspaceColorToken(ws.color);

  const hasStatusToReset = glyphStatus !== null || previewMessage !== null;

  return (
    <ContextMenuRoot key={ws.id}>
      <ContextMenuTrigger>
        <div
          className={cn(
            "relative group mx-2",
            "cursor-grab",
            isDragSource && "cursor-grabbing opacity-40",
          )}
          {...(rowDragProps as React.HTMLAttributes<HTMLDivElement>)}
          {...(rename.renaming ? { draggable: false } : {})}
        >
          <button
            type="button"
            aria-current={isActive ? "page" : undefined}
            onClick={() => onSelectWorkspace(ws.id)}
            className={cn(
              "block w-full px-3 py-2.5 rounded-(--radius-control) border-l-2 border-l-transparent",
              "text-left cursor-pointer select-none font-sans transition-colors",
              "text-foreground",
              isActive
                ? "bg-[var(--sidebar-item-selected-bg)] border-l-[var(--state-selected-indicator)]"
                : cn("bg-transparent hover:bg-[var(--state-hover-bg)]", attentionBorderClass),
            )}
          >
            <span className="grid grid-cols-[16px_minmax(0,1fr)] items-start gap-2">
              <span className="flex flex-col items-center gap-1 mt-0.5">
                <Icon
                  className="size-4 shrink-0 text-muted-foreground"
                  style={colorToken ? { color: colorToken } : undefined}
                  aria-hidden="true"
                />
                {(isSsh || isWsl) && <ConnectionStatusDot status={connectionStatus} />}
              </span>

              <span className="min-w-0">
                <span
                  className={cn(
                    "block text-app-body-emphasis truncate min-w-0",
                    ws.pinned && "pr-6",
                    "group-hover:pr-10 group-has-[:focus-visible]:pr-10",
                    isActive ? "text-foreground" : "text-muted-foreground",
                    nameEmphasis && "font-semibold",
                  )}
                >
                  {rename.renaming ? (
                    <WorkspaceNameInput
                      rename={rename}
                      className="m-0 w-full border-0 bg-transparent p-0 text-foreground outline-none"
                    />
                  ) : (
                    primaryText
                  )}
                </span>

                {hostLine && (
                  <span
                    className={cn(
                      "block text-app-micro mt-0.5 line-clamp-1 truncate",
                      isActive ? "text-foreground/70" : "text-muted-foreground/70",
                    )}
                  >
                    {hostLine}
                  </span>
                )}

                <span
                  className={cn(
                    "block text-app-micro mt-0.5 line-clamp-1 truncate",
                    isActive ? "text-foreground/70" : "text-muted-foreground/70",
                  )}
                  title={secondaryTitle}
                >
                  {pathLine}
                </span>

                {(branchName || taskIds.length > 0) && (
                  <span
                    className={cn(
                      "flex items-center gap-1 mt-0.5 text-app-micro min-w-0",
                      isActive ? "text-foreground/70" : "text-muted-foreground/70",
                    )}
                  >
                    {branchName && (
                      <>
                        <GitBranch
                          width={10}
                          height={10}
                          strokeWidth={1.5}
                          aria-hidden="true"
                          className="shrink-0"
                        />
                        <span className="truncate">{branchName}</span>
                      </>
                    )}
                    {taskIds.length > 0 && (
                      <span className="shrink-0 whitespace-nowrap">
                        {branchName && "· "}
                        {t("sidebar.task_count", { count: taskIds.length })}
                      </span>
                    )}
                  </span>
                )}

                {(shownGlyph || previewMessage) && (
                  <span
                    className={cn(
                      "flex items-center gap-1.5 mt-1 text-app-ui-sm min-w-0",
                      isActive ? "text-foreground/70" : "text-muted-foreground",
                    )}
                  >
                    {shownGlyph && (
                      <WorkspaceStatusGlyph
                        status={shownGlyph.status}
                        estimated={shownGlyph.estimated}
                        codex={shownGlyph.codex}
                      />
                    )}
                    {previewMessage && <span className="truncate">{previewMessage}</span>}
                  </span>
                )}
              </span>
            </span>
          </button>

          <PinToggle
            pinned={ws.pinned}
            workspaceName={ws.name}
            onToggle={() => onTogglePin(ws)}
            draggable={false}
            className={cn(
              "absolute top-2.5",
              ws.pinned
                ? "right-2 group-hover:right-7 group-has-[:focus-visible]:right-7"
                : "right-7",
            )}
          />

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
        </div>
      </ContextMenuTrigger>
      <WorkspaceMenuContent
        workspace={ws}
        handoff={handoff}
        onTogglePin={() => onTogglePin(ws)}
        onRename={rename.start}
        onColor={(color) => updateWorkspace({ color })}
        dismiss={{ disabled: !hasStatusToReset, onSelect: resetStatus }}
      />
    </ContextMenuRoot>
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

export function cardGlyph(
  claude: ClaudeStatus | null,
  estimated: EstimatedGlyph | null,
  codex: ClaudeStatus | null = null,
): { status: ClaudeStatus; estimated: boolean; codex?: true } | null {
  const told =
    codex !== null && (claude === null || STATUS_PRIORITY[codex] > STATUS_PRIORITY[claude])
      ? { status: codex, estimated: false, codex: true as const }
      : claude === null
        ? null
        : { status: claude, estimated: false };
  if (
    estimated === null ||
    (told !== null && STATUS_PRIORITY[told.status] >= STATUS_PRIORITY[estimated])
  ) {
    return told;
  }
  return { status: estimated, estimated: true };
}

export function cardPreview(
  entries: readonly Pick<StatusEntry, "status" | "message" | "since">[],
  glyph: ReturnType<typeof cardGlyph>,
): string | null {
  if (glyph?.codex || glyph?.estimated) return null;
  const told = glyph && glyph.status !== "running" ? glyph.status : undefined;
  const [latest] = entries
    .filter(({ status, message }) => message && (told === undefined || status === told))
    .sort((a, b) => b.since - a.since);
  if (!latest?.message) return null;
  const line = plainPreview(latest.message);
  return line.length > 50 ? `${cutText(line, 50)}…` : line;
}

function mergeStatusSlices(
  slices: readonly (Record<string, StatusEntry> | undefined)[],
): Record<string, StatusEntry> | undefined {
  const present = slices.filter((slice) => slice !== undefined);
  if (present.length <= 1) return present[0];
  return Object.assign({}, ...present);
}
