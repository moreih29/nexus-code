import { useMemo } from "react";
import { modelOfPage } from "../../services/remote/chat-model";
import { usePeerChat } from "../../services/remote/peer-chat";
import { type PeerReach, usePeerConnection, usePeerSendState } from "../../services/remote/room";
import { useSelfDeviceId } from "../../services/remote/self-device";
import type { RemoteTarget } from "../../state/stores/remote-view";
import { cn } from "../../utils/cn";
import { ChatAgentContext } from "../chat/chat-agent";
import type { OlderMessages } from "../chat/message-list";
import { RemoteChatView } from "./remote-chat-view";
import { useSessionGone, Waiting } from "./remote-pane-notices";
import { type RemoteSessionHost, RemoteSessionHostContext } from "./remote-session-host";
import { RemoteTerminal } from "./remote-terminal-pane";

export function RemoteSessionPane({
  target,
  visible,
  host = null,
}: {
  target: RemoteTarget;
  visible: boolean;
  host?: RemoteSessionHost | null;
}) {
  const { reach, controls } = usePeerConnection(target.deviceId, host === null);
  return (
    <RemoteSessionHostContext.Provider value={host}>
      <div
        className={cn(
          "absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden",
          reach !== "online" && "[&_*]:animate-none!",
        )}
        data-testid="remote-pane"
        data-reach={reach}
      >
        {target.kind === "terminal" ? (
          <RemoteTerminal target={target} visible={visible} reach={reach} controls={controls} />
        ) : (
          <RemoteChat target={target} visible={visible} reach={reach} controls={controls} />
        )}
      </div>
    </RemoteSessionHostContext.Provider>
  );
}

function RemoteChat({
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
  const { deviceId, workspaceId, tabId } = target;
  const { read, sendReady, loadEarlier, loadingEarlier } = usePeerChat(
    { deviceId, workspaceId, tabId },
    visible,
  );
  const peerSend = usePeerSendState(sendReady && controls);
  useSessionGone(visible && read.status === "gone");
  const page = read.status === "ready" ? read.value : null;
  const older = useMemo<OlderMessages | undefined>(
    () =>
      page && page.start > 0
        ? { count: page.start, loading: loadingEarlier, load: loadEarlier }
        : undefined,
    [page, loadingEarlier, loadEarlier],
  );
  const selfId = useSelfDeviceId();
  const { deviceName } = target;
  const model = useMemo(
    () =>
      page ? modelOfPage(page, { deviceId, deviceName, ...(selfId ? { selfId } : {}) }) : null,
    [page, deviceId, deviceName, selfId],
  );
  if (read.status !== "ready" || !page || !model) {
    return <Waiting read={read} reach={reach} device={target.deviceName} />;
  }
  return (
    <ChatAgentContext.Provider value={target.kind === "codex" ? "codex" : "claude"}>
      <RemoteChatView
        target={target}
        page={page}
        model={model}
        {...(older ? { older } : {})}
        visible={visible}
        reach={reach}
        peerSend={peerSend}
        controls={controls}
        selfId={selfId}
      />
    </ChatAgentContext.Provider>
  );
}
