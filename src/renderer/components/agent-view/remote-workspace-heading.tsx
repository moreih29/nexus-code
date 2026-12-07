import { ChevronDown, ChevronUp, Folder, GitBranch, SquareTerminal } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { RemoteWorkspace } from "../../../../packages/remote-protocol/src/rpc";
import { remoteDisplayName } from "../../services/remote/display-name";
import { cn } from "../../utils/cn";
import { HiddenSessionCount } from "../agent-list/session-status";
import { FoldChevron } from "../agent-list/session-tree-rows";

export type WorkspaceDisclosure = { count: number; open: boolean; toggle(): void };

export function WorkspaceHeading({
  name,
  workspace,
  fold,
  worktrees,
  terminals,
  menu,
  onDragOver,
}: {
  name: string;
  workspace: RemoteWorkspace | undefined;
  fold?: { folded: boolean; hidden: number; toggle(): void };
  worktrees?: WorkspaceDisclosure;
  terminals?: WorkspaceDisclosure;
  menu?: ReactNode;
  onDragOver?: ComponentProps<"div">["onDragOver"];
}) {
  const { t } = useTranslation();
  const Icon = workspace?.parentId ? GitBranch : Folder;
  const git = workspace?.git;
  const stands = git
    ? [
        remoteDisplayName(git.branch ?? ""),
        git.ahead > 0 ? `↑${git.ahead}` : "",
        git.behind > 0 ? `↓${git.behind}` : "",
        git.uncommitted > 0 ? "●" : "",
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  const title = (
    <>
      {fold ? (
        <FoldChevron folded={fold.folded} className="size-3" />
      ) : (
        <span aria-hidden className="size-3 shrink-0" />
      )}
      <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-semibold text-app-micro text-foreground">
        {remoteDisplayName(name)}
      </span>
      {stands && (
        <span className="w-0 grow truncate font-mono text-app-micro text-muted-foreground">
          {stands}
        </span>
      )}
      {fold && fold.hidden > 0 && <HiddenSessionCount count={fold.hidden} />}
    </>
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hovering during a native row drag reveals its drop targets
    <div
      onDragOver={onDragOver}
      className="flex min-w-0 items-center gap-1.5 px-2 pt-1.5 pb-0.5"
      data-testid="remote-workspace"
    >
      {fold ? (
        <button
          type="button"
          aria-expanded={!fold.folded}
          onClick={fold.toggle}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-(--radius-control) text-left outline-none hover:bg-[var(--state-hover-bg)] focus-visible:ring-1 focus-visible:ring-ring"
          data-testid="remote-workspace-fold"
        >
          {title}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1.5">{title}</span>
      )}
      {(worktrees || terminals || menu) && (
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {worktrees && (
            <DisclosureChip
              disclosure={worktrees}
              icon={GitBranch}
              label={t(
                worktrees.open
                  ? "agentView.remote.worktreesHide"
                  : "agentView.remote.worktreesShow",
                { count: worktrees.count, workspace: name },
              )}
              testId="remote-worktrees-toggle"
              workspaceId={workspace?.id}
            />
          )}
          {terminals && (
            <DisclosureChip
              disclosure={terminals}
              icon={SquareTerminal}
              label={
                terminals.open
                  ? t("agentView.remote.terminalsHide")
                  : t("agentView.remote.terminalsShow", { count: terminals.count })
              }
              testId="remote-terminals-toggle"
              workspaceId={workspace?.id}
            />
          )}
          {menu}
        </span>
      )}
    </div>
  );
}

export function DisclosureChip({
  disclosure: { count, open, toggle },
  icon: Icon,
  label,
  testId,
  workspaceId,
}: {
  disclosure: WorkspaceDisclosure;
  icon: typeof GitBranch;
  label: string;
  testId: string;
  workspaceId: string | undefined;
}) {
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={toggle}
      title={label}
      aria-label={label}
      className="flex shrink-0 items-center gap-1 rounded-full border border-border px-1.5 text-app-micro whitespace-nowrap text-(--state-selected-indicator) tabular-nums hover:bg-[var(--state-hover-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      data-testid={testId}
      data-workspace={workspaceId}
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      {count}
      <Chevron aria-hidden className="size-3 shrink-0" />
    </button>
  );
}

export function HungTerminals({ rows }: { rows: { key: string; row: ReactNode }[] }) {
  return (
    <div className="flex flex-col" data-testid="remote-hung-terminals">
      {rows.map(({ key, row }, i) => {
        const last = i === rows.length - 1;
        return (
          <div key={key} className="relative pl-5">
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute left-3.5 border-border border-l",
                i === 0 ? "-top-1" : "top-0",
                last ? "bottom-1/2 w-2.5 rounded-bl-sm border-b" : "bottom-0",
              )}
            />
            {!last && (
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3.5 w-2.5 border-border border-t"
              />
            )}
            {row}
          </div>
        );
      })}
    </div>
  );
}
