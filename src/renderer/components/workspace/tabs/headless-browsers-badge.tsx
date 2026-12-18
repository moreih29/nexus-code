import { Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { headlessBrowsersOf, useHeadlessBrowsersStore } from "@/state/stores/headless-browsers";

export function HeadlessBrowsersBadge({
  workspaceId,
  tabId,
}: {
  workspaceId: string;
  tabId: string;
}) {
  const { t } = useTranslation();
  const pages = useHeadlessBrowsersStore(
    useShallow((state) => headlessBrowsersOf(state.pages, workspaceId, tabId)),
  );
  if (pages.length === 0) return null;
  const label = t("tabBar.headless_browsers", { count: pages.length });
  const title = [label, ...pages.map((page) => page.title || page.url)].join("\n");
  return (
    <span
      role="img"
      aria-label={label}
      title={title}
      className="inline-flex shrink-0 items-center gap-0.5 text-app-micro text-muted-foreground"
    >
      <Globe aria-hidden width={12} height={12} strokeWidth={1.5} />
      {pages.length}
    </span>
  );
}
