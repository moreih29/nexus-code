import { GitBranch, type LucideIcon, Pin } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ClaudeStatus } from "../../../shared/claude/status";
import { type WorkspaceColor, workspaceColorToken } from "../../../shared/types/workspace-color";
import { cn } from "../../utils/cn";
import { WorkspaceStatusGlyph } from "../sidebar/workspace-status-glyph";
import { ContextMenuRoot, ContextMenuTrigger } from "../ui/context-menu";
import { useContextMenuHandoff } from "../ui/use-context-menu-handoff";
import type { CardGlyph } from "./card-preview";
import { PinToggle } from "./pin-toggle";
import type { WorkspaceEdits } from "./workspace-menu";
import { WorkspaceNameInput } from "./workspace-name-input";
import { useWorkspaceRename, type WorkspacePatch } from "./workspace-rename";

export interface WorkspaceCardEditing {
  update: (patch: WorkspacePatch) => void;
  onTogglePin?: () => void;
  renderMenu: (edits: WorkspaceEdits) => ReactNode;
}

export interface WorkspaceCardProps {
  name: string;
  color: WorkspaceColor;
  pinned: boolean;
  icon: LucideIcon;
  dot?: ReactNode;
  host?: string | null;
  path: string;
  pathTitle: string;
  branch?: string | null;
  tasks: number;
  attention: ClaudeStatus | null;
  glyph: CardGlyph | null;
  preview: string | null;
  selected: boolean;
  onSelect: () => void;
  editing?: WorkspaceCardEditing;
  removal?: ReactNode;
  dragging?: boolean;
  dragProps?: HTMLAttributes<HTMLElement>;
  className?: string;
}

export function WorkspaceCard({ editing, ...card }: WorkspaceCardProps) {
  return editing ? (
    <EditableCard {...card} editing={editing} />
  ) : (
    <CardBody {...card} pin={card.pinned && <PinnedMark />} />
  );
}

function EditableCard({
  editing,
  ...card
}: Omit<WorkspaceCardProps, "editing"> & { editing: WorkspaceCardEditing }) {
  const { update, renderMenu } = editing;
  const handoff = useContextMenuHandoff();
  const rename = useWorkspaceRename(card, update);
  const togglePin = editing.onTogglePin ?? (() => update({ pinned: !card.pinned }));
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger>
        <CardBody
          {...card}
          nameInput={
            rename.renaming && (
              <WorkspaceNameInput
                rename={rename}
                className="m-0 w-full border-0 bg-transparent p-0 text-foreground outline-none"
              />
            )
          }
          pin={
            <PinToggle
              pinned={card.pinned}
              workspaceName={card.name}
              onToggle={togglePin}
              draggable={false}
              className={cn(
                "absolute top-2.5",
                !card.removal
                  ? "right-2"
                  : card.pinned
                    ? "right-2 group-hover:right-7 group-has-[:focus-visible]:right-7"
                    : "right-7",
              )}
            />
          }
        />
      </ContextMenuTrigger>
      {renderMenu({
        handoff,
        onTogglePin: togglePin,
        onRename: rename.start,
        onColor: (color) => update({ color }),
      })}
    </ContextMenuRoot>
  );
}

function PinnedMark() {
  const { t } = useTranslation();
  return (
    <span
      role="img"
      aria-label={t("sidebar.pinned")}
      title={t("sidebar.pinned")}
      className="absolute top-2.5 right-2 inline-flex size-5 items-center justify-center text-[var(--state-selected-indicator)]"
    >
      <Pin className="size-3" fill="currentColor" aria-hidden="true" />
    </span>
  );
}

function CardBody({
  name,
  color,
  pinned,
  icon: Icon,
  dot,
  host,
  path,
  pathTitle,
  branch,
  tasks,
  attention,
  glyph,
  preview,
  selected,
  onSelect,
  removal,
  dragging,
  dragProps,
  className,
  nameInput,
  pin,
  ...rest
}: Omit<WorkspaceCardProps, "editing"> & {
  nameInput?: ReactNode;
  pin: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "color" | "onSelect">) {
  const { t } = useTranslation();
  const colorToken = workspaceColorToken(color);
  const line = selected ? "text-foreground/70" : "text-muted-foreground/70";
  return (
    <div
      {...rest}
      className={cn(
        "relative group",
        dragProps && "cursor-grab",
        dragging && "cursor-grabbing opacity-40",
        className,
      )}
      {...(dragProps as HTMLAttributes<HTMLDivElement> | undefined)}
      {...(nameInput ? { draggable: false } : {})}
      data-testid="workspace-card"
    >
      <button
        type="button"
        aria-current={selected ? "page" : undefined}
        onClick={onSelect}
        className={cn(
          "block w-full px-3 py-2.5 rounded-(--radius-control) border-l-2 border-l-transparent",
          "text-left cursor-pointer select-none font-sans transition-colors",
          "text-foreground",
          selected
            ? "bg-[var(--sidebar-item-selected-bg)] border-l-[var(--state-selected-indicator)]"
            : cn(
                "bg-transparent hover:bg-[var(--state-hover-bg)]",
                attention === "permissionPending" && "border-l-[var(--state-warning-fg)]",
                attention === "error" && "border-l-[var(--state-error-fg)]",
              ),
        )}
      >
        <span className="grid grid-cols-[16px_minmax(0,1fr)] items-start gap-2">
          <span className="flex flex-col items-center gap-1 mt-0.5">
            <Icon
              className="size-4 shrink-0 text-muted-foreground"
              style={colorToken ? { color: colorToken } : undefined}
              aria-hidden="true"
            />
            {dot}
          </span>

          <span className="min-w-0">
            <span
              className={cn(
                "block text-app-body-emphasis truncate min-w-0",
                pinned && "pr-6",
                removal
                  ? "group-hover:pr-10 group-has-[:focus-visible]:pr-10"
                  : pin && "group-hover:pr-6 group-has-[:focus-visible]:pr-6",
                selected ? "text-foreground" : "text-muted-foreground",
                attention === "needsInput" && "font-semibold",
              )}
            >
              {nameInput || name}
            </span>

            {host && (
              <span className={cn("block text-app-micro mt-0.5 line-clamp-1 truncate", line)}>
                {host}
              </span>
            )}

            <span
              className={cn("block text-app-micro mt-0.5 line-clamp-1 truncate", line)}
              title={pathTitle}
            >
              {path}
            </span>

            {(branch || tasks > 0) && (
              <span className={cn("flex items-center gap-1 mt-0.5 text-app-micro min-w-0", line)}>
                {branch && (
                  <>
                    <GitBranch
                      width={10}
                      height={10}
                      strokeWidth={1.5}
                      aria-hidden="true"
                      className="shrink-0"
                    />
                    <span className="truncate" title={branch}>
                      {branch}
                    </span>
                  </>
                )}
                {tasks > 0 && (
                  <span className="shrink-0 whitespace-nowrap">
                    {branch && "· "}
                    {t("sidebar.task_count", { count: tasks })}
                  </span>
                )}
              </span>
            )}

            {(glyph || preview) && (
              <span
                className={cn(
                  "flex items-center gap-1.5 mt-1 text-app-ui-sm min-w-0",
                  selected ? "text-foreground/70" : "text-muted-foreground",
                )}
              >
                {glyph && (
                  <WorkspaceStatusGlyph
                    status={glyph.status}
                    estimated={glyph.estimated}
                    codex={glyph.codex}
                  />
                )}
                {preview && <span className="truncate">{preview}</span>}
              </span>
            )}
          </span>
        </span>
      </button>
      {pin}
      {removal}
    </div>
  );
}
