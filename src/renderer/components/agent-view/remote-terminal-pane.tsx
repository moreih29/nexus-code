import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { appErrorFailed } from "../../../shared/error/app-error";
import { useBannerDismissal } from "../../hooks/use-banner-dismissal";
import { ipcCallResult } from "../../ipc/client";
import { forgetRemoteResult, useRemotePaneSeen } from "../../services/agent-view/remote-results";
import { surfaceError } from "../../services/error-surface/surface-error";
import {
  usePeerTerminal,
  usePeerTerminalSize,
  watchPeerTerminalTyping,
} from "../../services/remote/peer-terminal";
import {
  type PeerReach,
  refreshPeerSessions,
  usePeerSessions,
  usePeerTypes,
} from "../../services/remote/room";
import {
  TerminalInputQueueFullError,
  type TerminalTyping,
} from "../../services/remote/terminal-typing";
import { askOf, type RemoteTarget } from "../../state/stores/remote-view";
import { BannerDismissButton } from "../ui/banner";
import { openRemoteUrl } from "./open-remote-url";
import { Unreachable, useSessionGone, Waiting } from "./remote-pane-notices";
import { RemoteTerminalAsk } from "./remote-terminal-ask";
import { RemoteTerminalScreen } from "./remote-terminal-screen";

const TERMINAL_LINES = 2000;

export function RemoteTerminal({
  target,
  visible,
  reach,
  controls,
}: {
  target: RemoteTarget;
  visible: boolean;
  reach: PeerReach;
  controls: boolean;
}) {
  const { t } = useTranslation();
  const { deviceId, workspaceId, tabId } = target;
  const { read, older, wantOlder } = usePeerTerminal(
    { deviceId, workspaceId, tabId },
    TERMINAL_LINES,
    visible,
  );
  useSessionGone(visible && read.status === "gone");
  useEffect(() => {
    if (visible && read.status === "gone") forgetRemoteResult({ deviceId, workspaceId, tabId });
  }, [deviceId, read.status, tabId, visible, workspaceId]);
  const types = usePeerTypes(deviceId);
  const [answered, setAnswered] = useState<string | null>(null);
  const listed = usePeerSessions([deviceId], visible)[deviceId];
  const session =
    listed?.status === "ready"
      ? listed.list.sessions.find((s) => s.workspaceId === workspaceId && s.tabId === tabId)
      : undefined;
  useRemotePaneSeen(deviceId, session, visible && reach === "online");
  const ask = listed?.status === "ready" ? (session ? askOf(session) : undefined) : target.ask;
  const [typing, setTyping] = useState<TerminalTyping | null>(null);
  const onSize = usePeerTerminalSize(
    { deviceId, workspaceId, tabId },
    visible && reach === "online" && types && read.status === "ready",
  );
  useLayoutEffect(() => {
    setTyping(null);
    return watchPeerTerminalTyping({ deviceId, workspaceId, tabId }, setTyping, (error) => {
      const code =
        error instanceof TerminalInputQueueFullError ? error.code : "terminal-input-failed";
      surfaceError(appErrorFailed(String(error), { code }), { surface: "toast" });
    });
  }, [deviceId, workspaceId, tabId]);
  const terminalScope = ["remote-terminal", deviceId, workspaceId, tabId];
  const unreachableNotice = useBannerDismissal(
    [...terminalScope, "unreachable"],
    reach !== "online" ? [reach] : undefined,
    true,
  );
  const viewOnlyNotice = useBannerDismissal(
    [...terminalScope, "view-only"],
    types ? undefined : [true],
    true,
  );
  if (read.status !== "ready") {
    return <Waiting read={read} reach={reach} device={target.deviceName} />;
  }
  return (
    <>
      <RemoteTerminalScreen
        text={read.value.text}
        older={older}
        onWantOlder={wantOlder}
        {...(read.value.caret ? { caret: read.value.caret } : {})}
        {...(typing && visible && types && reach === "online" ? { typing } : {})}
        onSize={onSize}
        onOpenUrl={(url) => openRemoteUrl(url, target.deviceName)}
      />
      {visible && reach === "online" && controls && ask && ask.requestId !== answered && (
        <RemoteTerminalAsk
          key={ask.requestId}
          ask={ask}
          onAnswer={(decision) =>
            ipcCallResult("remote", "peerTerminalAnswer", {
              deviceId,
              workspaceId,
              tabId,
              requestId: ask.requestId,
              decision,
            })
          }
          onAnswered={() => {
            setAnswered(ask.requestId);
            refreshPeerSessions(deviceId);
          }}
        />
      )}
      {reach !== "online" ? (
        <Unreachable reach={reach} device={target.deviceName} notice={unreachableNotice} />
      ) : (
        !types &&
        !viewOnlyNotice.dismissed && (
          <div
            className="flex shrink-0 items-center gap-2 border-border border-t px-3 py-1.5 text-app-micro text-muted-foreground"
            data-testid="remote-terminal-view-only"
          >
            <span className="flex-1">
              {t("agentView.remote.terminalViewOnly", { device: target.deviceName })}
            </span>
            <BannerDismissButton dismiss={viewOnlyNotice.dismiss} />
          </div>
        )
      )}
    </>
  );
}
