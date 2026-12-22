import { useTranslation } from "react-i18next";
import { Button } from "../../ui/button";

export type BlockedReach = "files" | "web";

export function PreviewReachBar({
  blocked,
  onAllow,
}: {
  blocked: BlockedReach;
  onAllow: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="flex items-center gap-2 px-3 py-1 text-app-ui-sm text-[var(--state-warning-fg)] bg-[var(--state-warning-bg)] border-b border-[var(--state-warning-border)]"
      data-testid="html-preview-blocked"
    >
      <span className="min-w-0 flex-1">
        {blocked === "files" ? t("preview.blocked_files") : t("preview.blocked_web")}
      </span>
      <Button size="sm" variant="outline" className="h-6" onClick={onAllow}>
        {t("preview.allow_both")}
      </Button>
    </div>
  );
}
