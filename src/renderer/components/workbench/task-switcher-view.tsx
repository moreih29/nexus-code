import { Check, ChevronDown, GitBranch } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import { portsLabel } from "../../../shared/pty/ports";
import { WorkspaceStatusGlyph } from "../sidebar/workspace-status-glyph";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import type { cardGlyph } from "./card-preview";

const SHOWN_PORTS = 2;
const NO_PORTS: readonly { port: number }[] = [];

export function TaskSwitcherView({
  rootName,
  taskName,
  badge,
  maxWidth,
  items,
  onShowAgentList,
  children,
}: {
  rootName: string | undefined;
  taskName: string | undefined;
  badge?: ReactNode;
  maxWidth?: number;
  items: ReactNode;
  onShowAgentList: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger>
        <button
          type="button"
          aria-label={t("task.switcher_aria")}
          title={rootName ?? taskName}
          style={maxWidth === undefined ? undefined : { maxWidth: `min(40%, ${maxWidth}px)` }}
          className={cn(
            "app-no-drag absolute left-1/2 -translate-x-1/2 max-w-[40%]",
            "flex items-center gap-1.5 whitespace-nowrap px-2 h-7 rounded-(--radius-control)",
            "text-app-body-emphasis text-foreground",
            "hover:bg-[var(--state-hover-bg)] data-[state=open]:bg-[var(--state-active-bg)]",
            "transition-colors duration-150",
          )}
        >
          {rootName && <span className="truncate">{rootName}</span>}
          {taskName && (
            <>
              <GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate">{taskName}</span>
            </>
          )}
          {badge}
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center">
        {items}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onShowAgentList}>{t("task.show_agent_list")}</DropdownMenuItem>
        {children}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

export function TaskSwitcherItem({
  name,
  active,
  glyph,
  branch,
  ports = NO_PORTS,
  disabled,
  onSelect,
}: {
  name: string;
  active: boolean;
  glyph: ReturnType<typeof cardGlyph>;
  branch: string | null;
  ports?: readonly { port: number }[];
  disabled?: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenuItem disabled={disabled} onSelect={onSelect}>
      <span className="flex items-center gap-2 min-w-0">
        <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
          {active && <Check className="size-3.5" aria-hidden="true" />}
        </span>
        <span className="truncate max-w-[240px]">{name}</span>
        {glyph && <WorkspaceStatusGlyph status={glyph.status} codex={glyph.codex} />}
      </span>
      {branch && (
        <span className="ml-4 truncate max-w-[180px] text-muted-foreground" title={branch}>
          {branch}
        </span>
      )}
      {ports.length > 0 && (
        <span
          className="ml-3 shrink-0 tabular-nums text-muted-foreground"
          title={t("task.ports_title", { ports: portsLabel(ports, ports.length) })}
        >
          {portsLabel(ports, SHOWN_PORTS)}
        </span>
      )}
    </DropdownMenuItem>
  );
}
