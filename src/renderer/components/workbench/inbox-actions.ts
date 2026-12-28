import {
  type InboxItem,
  inboxOf,
  isRemoteItem,
  nextInboxItem,
  type RemoteInboxItem,
} from "../../services/agent-sessions/inbox";
import { goToSession, markRead, readInbox } from "../../services/agent-sessions/use-inbox";
import { viewingKey } from "../../services/agent-sessions/viewing";
import { activeKey, isRemoteKey, remoteSessionKey } from "../../services/agent-view/layout";
import { peerServes } from "../../services/remote/room";
import { selectPeerWorkspace } from "../../state/operations/workspace-selection";
import { isAgentViewShown, useAgentViewStore } from "../../state/stores/agent-view";
import { useAppFocusStore } from "../../state/stores/app-focus";
import { peerTabId, peerTargetId, usePeerWorkspaceStore } from "../../state/stores/peer-workspace";
import { useRemoteInboxStore } from "../../state/stores/remote-inbox";
import { listedRemoteTarget, openRemoteSession } from "../../state/stores/remote-view";
import { peerTarget } from "../peer-workspace/room";
import { showPeerWorkspaceSession } from "../peer-workspace/session-placement";

function goToRemoteItem({ remote }: RemoteInboxItem): void {
  const { accountKey, peer, workspace, listed } = remote;
  if (!listed) {
    useAgentViewStore.getState().setMode("agents");
    return;
  }
  const target = listedRemoteTarget(peer, workspace, listed);
  if (isAgentViewShown() || !workspace) {
    openRemoteSession(target);
    return;
  }
  const at = peerTarget(accountKey, peer, workspace);
  selectPeerWorkspace(at);
  showPeerWorkspaceSession(at, target);
}

export function goToInboxItem(item: InboxItem): void {
  if (isRemoteItem(item)) goToRemoteItem(item);
  else goToSession(item.session);
}

function remoteViewingKey(): string | null {
  if (!useAppFocusStore.getState().focused) return null;
  if (isAgentViewShown()) {
    const key = activeKey(useAgentViewStore.getState());
    return key !== null && isRemoteKey(key) ? key : null;
  }
  const { active, views } = usePeerWorkspaceStore.getState();
  const view = active ? views[peerTargetId(active)] : undefined;
  const tab = view?.tabs.find((each) => peerTabId(each) === view.activePath);
  return tab?.type === "peer.session" ? remoteSessionKey(tab.target) : null;
}

export async function goToNextWaiting(): Promise<void> {
  const { items } = inboxOf([
    ...(await readInbox()).items,
    ...useRemoteInboxStore.getState().items,
  ]);
  const next = nextInboxItem(items, viewingKey() ?? remoteViewingKey());
  if (next) goToInboxItem(next);
}

export function markInboxRead(items: readonly InboxItem[]): void {
  markRead(items.filter((item) => !isRemoteItem(item)));
  useRemoteInboxStore.getState().results?.markSeen(
    items.filter(isRemoteItem).flatMap(({ remote: { peer, listed } }) =>
      listed
        ? [
            {
              deviceId: peer.id,
              session: listed,
              hostReceipts: peerServes(peer, "sessions.markSeen"),
            },
          ]
        : [],
    ),
  );
}
