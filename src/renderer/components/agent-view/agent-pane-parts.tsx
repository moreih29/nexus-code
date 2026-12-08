import { useTranslation } from "react-i18next";
import { useRemoteTarget } from "@/state/stores/remote-view";
import { useUIStore } from "@/state/stores/ui";
import { cn } from "@/utils/cn";
import { Button } from "../ui/button";
import { OfflineWorkspace, useWorkspaceOffline } from "../workspace/offline-workspace";
import { RemoteSessionPane } from "./remote-pane";

export function RemotePaneHost({
  sessionKey,
  front,
  viewShown,
}: {
  sessionKey: string;
  front: boolean;
  viewShown: boolean;
}) {
  const target = useRemoteTarget(sessionKey);
  if (!target) return null;
  return (
    <div className={cn("absolute inset-0", !front && "hidden")} data-front={front || undefined}>
      <RemoteSessionPane target={target} visible={viewShown && front} />
    </div>
  );
}

export function goToTabLabel(type: string | undefined): string {
  if (type === "editor") return "agentView.pane.show_file_tab";
  if (type === "claude") return "agentList.detail.show_claude_tab";
  if (type === "codex") return "agentList.detail.show_codex_tab";
  return "agentList.detail.show_terminal";
}

export function EmptyPane() {
  const { t } = useTranslation();
  const listHidden = useUIStore((s) => s.sidebarHidden);
  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col items-center gap-1 pt-12 select-none">
      <span className="text-app-ui-sm text-stone-gray">{t("agentView.pane.empty")}</span>
      <span className="text-app-ui-sm text-muted-foreground">{t("agentView.pane.empty_hint")}</span>
      {listHidden && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-events-auto mt-2 h-6 px-2.5 text-app-ui-sm"
          onClick={() => useUIStore.getState().setPanelHidden("sidebar", false)}
        >
          {t("agentView.pane.open_list")}
        </Button>
      )}
    </div>
  );
}

export function OfflinePane({ workspaceId }: { workspaceId: string }) {
  if (!useWorkspaceOffline(workspaceId)) return null;
  return (
    <div className="absolute inset-0 flex items-center justify-center island-surface">
      <OfflineWorkspace workspaceId={workspaceId} />
    </div>
  );
}
