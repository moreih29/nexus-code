import { type KeyboardEvent, memo, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSessionActivity } from "@/services/agent-sessions/use-family";
import { useAgents } from "@/services/agent-view/use-agents";
import { type AgentListGrouping, useAgentViewStore } from "@/state/stores/agent-view";
import { SIDEBAR_WIDTH_MIN, useUIStore } from "@/state/stores/ui";
import { cn } from "@/utils/cn";
import { LocalSessionMenus } from "../agent-list/local-session-menu";
import { SearchInput } from "../ui/search-input";
import { SidebarResizeHandle } from "../workbench/sidebar-resize-handle";
import { SystemStatsFooter } from "../workbench/system-stats";
import { NoWorkspaces } from "./agent-sidebar-empty";
import { StatusGroups } from "./agent-sidebar-status";
import { WorkspaceGroups } from "./agent-sidebar-workspaces";
import { RemoteSessions } from "./remote-sessions";

const GROUPINGS: readonly AgentListGrouping[] = ["status", "workspace"];

export const AgentSidebar = memo(function AgentSidebar({ shown }: { shown: boolean }) {
  const { t } = useTranslation();
  const sidebarWidth = useUIStore((s) => s.sidebarWidth);
  const agents = useAgents();
  const grouping = useAgentViewStore((s) => s.grouping);
  const ids = useMemo(
    () => agents.families.flatMap((family) => family.worktrees.map((w) => w.workspace.id)),
    [agents],
  );
  const activity = useSessionActivity(ids, true);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  return (
    <aside
      data-side-panel="sidebar"
      className="relative flex flex-col"
      style={{ width: sidebarWidth, minWidth: SIDEBAR_WIDTH_MIN }}
    >
      <div
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-(--radius-island) island-surface"
        data-testid="agent-sidebar"
      >
        <div className="flex shrink-0 flex-col gap-2 px-3 pt-3 pb-2">
          <div className="flex items-center gap-2">
            <span className="text-app-label text-muted-foreground uppercase">
              {t("agentView.list.title")}
            </span>
          </div>
          <fieldset
            aria-label={t("agentView.list.group_by")}
            className="flex flex-wrap items-center gap-1"
          >
            <span className="mr-0.5 text-app-micro whitespace-nowrap text-muted-foreground">
              {t("agentView.list.group_by")}
            </span>
            {GROUPINGS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={grouping === value}
                onClick={() => useAgentViewStore.getState().setGrouping(value)}
                className={cn(
                  "flex items-center rounded-full border px-2 py-0.5 text-app-micro whitespace-nowrap transition-colors",
                  grouping === value
                    ? "border-[var(--state-selected-indicator)] bg-[var(--sidebar-item-selected-bg)] text-foreground"
                    : "border-border text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground",
                )}
              >
                {t(`agentView.list.grouping.${value}`)}
              </button>
            ))}
          </fieldset>
          <SearchInput
            value={query}
            onChange={setQuery}
            label={t("agentList.list.search")}
            inputRef={searchRef}
            onKeyDown={(event) => fromSearch(event, listRef.current)}
            data-testid="agent-sidebar-search"
          />
        </div>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys come from the rows' own buttons */}
        <div
          ref={listRef}
          className="app-scrollbar min-h-0 flex-1 overflow-y-auto px-1.5 pb-3"
          onKeyDown={(event) => stepRows(event, searchRef.current)}
        >
          <LocalSessionMenus>
            <RemoteSessions
              query={query}
              shown={shown}
              renderWorkspaces={
                grouping === "workspace"
                  ? (remoteMatches) =>
                      agents.families.length === 0 ? (
                        <NoWorkspaces />
                      ) : (
                        <WorkspaceGroups
                          agents={agents}
                          activity={activity}
                          query={query}
                          shown={shown}
                          remoteMatches={remoteMatches}
                        />
                      )
                  : undefined
              }
              renderStatus={
                grouping === "status"
                  ? (remote, results) => (
                      <StatusGroups
                        agents={agents}
                        activity={activity}
                        query={query}
                        remote={remote}
                        results={results}
                      />
                    )
                  : undefined
              }
            />
          </LocalSessionMenus>
        </div>
        <SystemStatsFooter />
      </div>
      <SidebarResizeHandle />
    </aside>
  );
});

export function stepRows(event: KeyboardEvent<HTMLDivElement>, search: HTMLElement | null): void {
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const here = event.target as HTMLElement;
  if (!here.matches("[data-agent-row]")) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-agent-row]")];
  const at = rows.indexOf(here);
  const next =
    event.key === "Home"
      ? rows[0]
      : event.key === "End"
        ? rows.at(-1)
        : rows[at + (event.key === "ArrowDown" ? 1 : -1)];
  const target = next ?? (at === 0 && event.key === "ArrowUp" ? search : null);
  if (!target) return;
  event.preventDefault();
  target.focus();
}

export function fromSearch(event: KeyboardEvent<HTMLInputElement>, list: HTMLElement | null): void {
  if (event.key !== "ArrowDown" && event.key !== "Enter") return;
  const first = list?.querySelector<HTMLElement>("[data-agent-row]");
  if (!first) return;
  if (event.key === "Enter") {
    if (event.currentTarget.value.trim() === "") return;
    event.preventDefault();
    first.click();
    return;
  }
  event.preventDefault();
  first.focus();
}
