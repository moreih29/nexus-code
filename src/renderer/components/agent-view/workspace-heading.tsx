import { ChevronDown, ChevronUp, Folder, GitBranch, SquareTerminal } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { GitFacts } from "../../../shared/git/facts";
import type { SessionCounts } from "../../services/agent-sessions/session-tree";
import { remoteDisplayName } from "../../services/remote/display-name";
import { cn } from "../../utils/cn";
import { HiddenSessionCount } from "../agent-list/session-status";
import { FoldChevron, StateSummary, summedStates } from "../agent-list/session-tree-rows";

export interface WorkspaceDisclosure {
  readonly count: number;
  readonly open: boolean;
  toggle(): void;
}

export interface WorkspaceHeadingState {
  readonly workspaceId: string;
  readonly worktree: boolean;
  readonly fold?: { readonly folded: boolean; readonly hidden: number; toggle(): void };
  readonly counts?: SessionCounts;
  readonly worktrees?: WorkspaceDisclosure;
  readonly terminals?: WorkspaceDisclosure;
  readonly onDragOver?: ComponentProps<"div">["onDragOver"];
}

export interface WorkspaceHeadingFacts {
  readonly name: string;
  readonly git?: Partial<GitFacts>;
  readonly color?: string;
  readonly where?: ReactNode;
  readonly menu?: ReactNode;
  readonly nameInput?: ReactNode;
}

function gitLine(name: string, git: Partial<GitFacts> | undefined): string {
  if (!git) return "";
  const { branch, ahead = 0, behind = 0, uncommitted = 0 } = git;
  return [
    branch === name ? "" : remoteDisplayName(branch ?? ""),
    ahead > 0 ? `↑${ahead}` : "",
    behind > 0 ? `↓${behind}` : "",
    uncommitted > 0 ? "●" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function WorkspaceHeading({
  workspaceId,
  worktree,
  fold,
  counts,
  worktrees,
  terminals,
  onDragOver,
  name,
  git,
  color,
  where,
  menu,
  nameInput,
}: WorkspaceHeadingState & WorkspaceHeadingFacts) {
  const { t } = useTranslation();
  const Icon = worktree ? GitBranch : Folder;
  const line = gitLine(name, git);
  const hidden = fold?.hidden ?? 0;
  const shownName = remoteDisplayName(name);
  const mark = (
    <>
      {fold ? (
        <FoldChevron folded={fold.folded} className={worktree ? "size-3" : undefined} />
      ) : (
        <span aria-hidden className="size-3 shrink-0" />
      )}
      {color ? (
        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />
      ) : (
        <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      )}
    </>
  );
  const title = (
    <>
      {mark}
      <span
        className={cn(
          "min-w-0 truncate font-medium text-foreground",
          worktree ? "text-app-micro" : "text-app-ui-sm",
        )}
        title={shownName}
      >
        {shownName}
      </span>
      {where}
      {(line || hidden > 0 || (counts && summedStates(counts).length > 0)) && (
        <span
          className="w-0 grow truncate font-mono text-app-micro text-muted-foreground"
          title={line || undefined}
        >
          {line}
        </span>
      )}
      {hidden > 0 && <HiddenSessionCount count={hidden} />}
      {counts && <StateSummary counts={counts} />}
    </>
  );
  const row = "flex min-w-0 flex-1 items-center gap-1.5 self-stretch";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hovering during a native row drag reveals its drop targets
    <div
      onDragOver={onDragOver}
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded-(--radius-control) px-1 hover:bg-[var(--state-hover-bg)]",
        worktree ? "h-6" : "h-7",
      )}
      data-testid="workspace-heading"
      data-workspace={workspaceId}
    >
      {nameInput ? (
        <div className={row}>
          {mark}
          {nameInput}
        </div>
      ) : fold ? (
        <button
          type="button"
          aria-expanded={!fold.folded}
          onClick={fold.toggle}
          className={cn(row, "text-left outline-none focus-visible:ring-1 focus-visible:ring-ring")}
          data-testid="workspace-heading-fold"
        >
          {title}
        </button>
      ) : (
        <span className={row}>{title}</span>
      )}
      {!nameInput && worktrees && (
        <DisclosureChip
          disclosure={worktrees}
          icon={GitBranch}
          label={t(
            worktrees.open ? "agentView.list.worktreesHide" : "agentView.list.worktreesShow",
            { count: worktrees.count, workspace: shownName },
          )}
          testId="workspace-worktrees-toggle"
        />
      )}
      {!nameInput && terminals && (
        <DisclosureChip
          disclosure={terminals}
          icon={SquareTerminal}
          label={
            terminals.open
              ? t("agentView.list.terminalsHide")
              : t("agentView.list.terminalsShow", { count: terminals.count })
          }
          testId="workspace-terminals-toggle"
        />
      )}
      {!nameInput && menu}
    </div>
  );
}

function DisclosureChip({
  disclosure: { count, open, toggle },
  icon: Icon,
  label,
  testId,
}: {
  disclosure: WorkspaceDisclosure;
  icon: typeof GitBranch;
  label: string;
  testId: string;
}) {
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={toggle}
      title={label}
      aria-label={label}
      className="flex shrink-0 items-center gap-0.5 rounded-full border border-border px-1 text-app-micro whitespace-nowrap text-(--state-selected-indicator) tabular-nums hover:bg-[var(--state-hover-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      data-testid={testId}
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      {count}
      <Chevron aria-hidden className="size-3 shrink-0" />
    </button>
  );
}

export function HungTerminals({ rows }: { rows: { key: string; row: ReactNode }[] }) {
  return (
    <div className="flex flex-col" data-testid="workspace-terminals">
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
