import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/button";
import { REFRESHING_INDICATOR_DELAY_MS } from "./diff-content-loader";

export interface DiffSide {
  path: string;
  ref: string;
}

function useDelayed(active: boolean): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), REFRESHING_INDICATOR_DELAY_MS);
    return () => clearTimeout(timer);
  }, [active]);
  return shown;
}

export function DiffFrame({
  left,
  right,
  refreshing,
  badge,
  onReload,
  canReload = true,
  children,
}: {
  left: DiffSide;
  right: DiffSide;
  refreshing: boolean;
  badge?: ReactNode;
  onReload: () => void;
  canReload?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const showRefreshing = useDelayed(refreshing);
  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <div className="flex h-9 shrink-0 items-center justify-between gap-3 border-b border-border bg-muted px-3 text-app-ui-sm">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <SideLabel label={t("editor.left")} side={left} />
          <span className="text-muted-foreground">→</span>
          <SideLabel label={t("editor.right")} side={right} />
        </div>
        <div className="flex shrink-0 items-center gap-2 text-muted-foreground">
          {showRefreshing && <span>{t("editor.refreshing")}</span>}
          {badge}
          <Button type="button" variant="ghost" size="sm" disabled={!canReload} onClick={onReload}>
            {t("editor.reload")}
          </Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}

function SideLabel({ label, side }: { label: string; side: DiffSide }) {
  return (
    <div className="min-w-0 truncate">
      <span className="text-muted-foreground">{label}</span>{" "}
      <span className="text-foreground" title={side.path}>
        {side.path}
      </span>{" "}
      <span className="text-muted-foreground text-[0.75em]">({side.ref})</span>
    </div>
  );
}
