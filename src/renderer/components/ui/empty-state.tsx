import { cn } from "@/utils/cn";
import { Button } from "./button";

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  disabled?: boolean;
  note?: string;
  secondaryLabel?: string;
  onSecondary?: () => void;
  className?: string;
  tone?: "label" | "status";
}

export function EmptyState({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  disabled = false,
  note,
  secondaryLabel,
  onSecondary,
  className,
  tone = "label",
}: EmptyStateProps) {
  const action =
    actionLabel && onAction ? (
      <Button type="button" variant="default" size="sm" onClick={onAction} disabled={disabled}>
        {actionLabel}
      </Button>
    ) : null;
  const secondary =
    secondaryLabel && onSecondary ? (
      <Button type="button" variant="outline" size="sm" onClick={onSecondary}>
        {secondaryLabel}
      </Button>
    ) : null;
  return (
    <div
      className={cn(
        "flex flex-1 flex-col items-center justify-center-safe gap-3 px-5 py-8 text-center",
        className,
      )}
    >
      {icon ? <div className="text-muted-foreground">{icon}</div> : null}
      <div className="flex flex-col gap-1">
        <p
          className={cn(
            "text-muted-foreground",
            tone === "label" ? "text-app-label uppercase" : "text-app-ui-sm",
          )}
        >
          {title}
        </p>
        {description ? (
          <p className="max-w-[260px] text-app-ui-sm text-muted-foreground">{description}</p>
        ) : null}
        {note ? <p className="max-w-[260px] text-app-ui-sm text-muted-foreground">{note}</p> : null}
      </div>
      {action || secondary ? (
        <div className="flex flex-wrap justify-center gap-2">
          {action}
          {secondary}
        </div>
      ) : null}
    </div>
  );
}
