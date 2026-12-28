import type { ReactNode } from "react";
import { cn } from "@/utils/cn";

export function TabFace({
  lead,
  icon,
  glyph,
  name,
  suffix,
  title,
  color,
  italic,
  dimmed,
  struck,
  ended,
  input,
  marks,
  dirty,
}: {
  lead?: ReactNode;
  icon?: ReactNode;
  glyph?: ReactNode;
  name: string;
  suffix?: string;
  title?: string;
  color?: string;
  italic?: boolean;
  dimmed?: boolean;
  struck?: boolean;
  ended?: boolean;
  input?: ReactNode;
  marks?: ReactNode;
  dirty?: boolean;
}) {
  return (
    <>
      {lead}
      {icon}
      {glyph && (
        <span data-tab-icon className="inline-flex empty:hidden">
          {glyph}
        </span>
      )}
      {input || (
        <>
          <span
            title={title}
            className={cn(
              "min-w-0 max-w-64 truncate",
              italic && "italic",
              dimmed && "opacity-50",
              struck && "line-through decoration-(--state-error-fg)",
            )}
            style={color ? { color } : undefined}
          >
            {name}
            {ended && (
              <span aria-hidden className="text-muted-foreground/60">
                {" "}
                ·
              </span>
            )}
            {suffix && <span className="text-muted-foreground/60"> · {suffix}</span>}
          </span>
          {marks}
        </>
      )}
      {dirty && (
        <span aria-hidden className="flex items-center justify-center size-2 shrink-0">
          <span className="size-2 rounded-full bg-[var(--tab-modified-dot)]" />
        </span>
      )}
    </>
  );
}
