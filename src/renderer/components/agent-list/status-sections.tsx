import { CheckCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import type { RowGroup } from "../../services/agent-sessions/rows";
import { IconButton } from "../ui/icon-button";
import { GROUP_STATE, GROUP_TINT, StateGlyph } from "./session-status";
import { FoldChevron } from "./session-tree-rows";

export interface StatusSection {
  group: RowGroup;
  count: number;
  folded: boolean;
  onToggle: () => void;
  onMarkRead?: () => void;
  body: () => ReactNode;
}

export function StatusSections({
  sections,
  searching,
  empty,
  className = "flex flex-col gap-3 p-2",
  sectionClassName = "flex flex-col gap-1",
  testId,
  sectionTestId,
  testPrefix,
}: {
  sections: readonly StatusSection[];
  searching: boolean;
  empty?: ReactNode;
  className?: string;
  sectionClassName?: string;
  testId: string;
  sectionTestId?: string;
  testPrefix?: string;
}) {
  const { t } = useTranslation();
  if (empty !== undefined && sections.every(({ count }) => count === 0)) return empty;
  return (
    <div className={className} data-testid={testId}>
      {sections.map((section) => {
        const label = t(`agentList.group.${section.group}`);
        if (section.count === 0) {
          if (searching) return null;
          return (
            <section key={section.group} aria-label={label}>
              <StatusGroupHeading group={section.group} count={0} />
            </section>
          );
        }
        return (
          <section
            key={section.group}
            aria-label={label}
            className={sectionClassName}
            data-testid={sectionTestId}
          >
            <StatusGroupHeading
              group={section.group}
              count={section.count}
              folded={section.folded}
              onToggle={section.onToggle}
              onMarkRead={section.onMarkRead}
              testPrefix={testPrefix}
            />
            {!section.folded && section.body()}
          </section>
        );
      })}
    </div>
  );
}

export function ListNote({ children }: { children: ReactNode }) {
  return <p className="p-4 text-app-ui-sm text-muted-foreground">{children}</p>;
}

export function StatusGroupHeading({
  group,
  count,
  folded = false,
  onToggle,
  onMarkRead,
  testPrefix = "agent-list",
}: {
  group: RowGroup;
  count: number;
  folded?: boolean;
  onToggle?: () => void;
  onMarkRead?: () => void;
  testPrefix?: string;
}) {
  const { t } = useTranslation();
  const label = t(`agentList.group.${group}`);
  if (count === 0) {
    return (
      <h3 className="flex h-7 items-center gap-1.5 px-2 text-app-ui-sm text-muted-foreground opacity-60">
        <span aria-hidden className="size-3.5 shrink-0" />
        <StateGlyph state={GROUP_STATE[group]} still />
        <span>{label}</span>
        <span className="tabular-nums">0</span>
      </h3>
    );
  }
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        aria-expanded={!folded}
        onClick={onToggle}
        className={cn(
          "flex h-7 shrink-0 items-center gap-1.5 rounded-(--radius-control) px-2 text-app-ui-sm font-medium whitespace-nowrap outline-none hover:bg-[var(--state-hover-bg)] focus-visible:ring-1 focus-visible:ring-ring",
          GROUP_TINT[group],
        )}
      >
        <FoldChevron folded={folded} />
        <StateGlyph state={GROUP_STATE[group]} />
        <span>{label}</span>
        <span className="tabular-nums">{count}</span>
      </button>
      {onMarkRead && (
        <IconButton
          label={t("inbox.mark_read")}
          onClick={onMarkRead}
          data-testid={`${testPrefix}-mark-read`}
        >
          <CheckCheck aria-hidden className="size-3.5" />
        </IconButton>
      )}
    </div>
  );
}
