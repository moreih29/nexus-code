import { CloudOff } from "lucide-react";
import { useContext, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { useBannerDismissal } from "../../hooks/use-banner-dismissal";
import type { ChatModel } from "../../services/chat/model";
import type { PeerReach, PeerRead } from "../../services/remote/room";
import { StatusLine } from "../chat/status-line";
import { BannerDismissButton } from "../ui/banner";
import { RemoteSessionHostContext } from "./remote-session-host";

export function useSessionGone(gone: boolean): void {
  const onGone = useContext(RemoteSessionHostContext)?.onGone;
  useEffect(() => {
    if (gone) onGone?.();
  }, [gone, onGone]);
}

export function Waiting({
  read,
  reach,
  device,
}: {
  read: { status: PeerRead<unknown>["status"] };
  reach: PeerReach;
  device: string;
}) {
  const { t } = useTranslation();
  const text =
    reach === "disconnected" && read.status !== "gone"
      ? t("agentView.remote.disconnected")
      : reach === "offline" && read.status !== "gone"
        ? t("agentView.remote.offline", { device })
        : read.status === "loading"
          ? t("agentView.remote.loading")
          : read.status === "gone"
            ? t("agentView.remote.gone")
            : t("agentView.remote.unavailable");
  return (
    <p className="m-auto px-4 text-center text-app-ui-sm text-muted-foreground" role="status">
      {text}
    </p>
  );
}

export function Unreachable({
  reach,
  device,
  goalBar,
  notice,
}: {
  reach: PeerReach;
  device: string;
  goalBar?: React.ReactNode;
  notice?: ReturnType<typeof useBannerDismissal>;
}) {
  const { t } = useTranslation();
  if (notice?.dismissed && !goalBar) return null;
  return (
    <div className="shrink-0 px-4 pt-1 pb-3">
      {goalBar && <div className="mx-auto mb-2 max-w-[860px]">{goalBar}</div>}
      {!notice?.dismissed && (
        <div
          role="status"
          className="mx-auto flex max-w-[860px] items-center gap-2 rounded-(--radius-raised) border border-border border-dashed px-3 py-2.5 text-app-ui-sm text-muted-foreground"
        >
          <CloudOff aria-hidden className="size-3.5 shrink-0" />
          <span className="flex-1">
            {reach === "disconnected"
              ? t("agentView.remote.disconnectedLast")
              : t("agentView.remote.offlineLast", { device })}
          </span>
          {notice && <BannerDismissButton dismiss={notice.dismiss} />}
        </div>
      )}
    </div>
  );
}

export function ViewOnly({
  model,
  device,
  goalBar,
  notice,
}: {
  model: ChatModel;
  device: string;
  goalBar?: React.ReactNode;
  notice: ReturnType<typeof useBannerDismissal>;
}) {
  const { t } = useTranslation();
  if (notice.dismissed && !goalBar && !model.running) return null;
  return (
    <div className="shrink-0 px-4 py-2" data-testid="remote-view-only">
      <div className="mx-auto flex max-w-[860px] flex-col gap-2">
        {goalBar}
        {(model.permissions.length > 0 || model.running) && <StatusLine model={model} />}
        {!notice.dismissed && (
          <div className="flex items-center gap-2 rounded-(--radius-raised) border border-border border-dashed px-3 py-2.5 text-app-ui-sm text-muted-foreground">
            <span className="flex-1">{t("agentView.remote.viewOnlyNote", { device })}</span>
            <BannerDismissButton dismiss={notice.dismiss} />
          </div>
        )}
      </div>
    </div>
  );
}
