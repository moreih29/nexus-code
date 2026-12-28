import type {
  RemoteConsent,
  RemoteSession,
  RemoteWorkspace,
} from "../../../../packages/remote-protocol/src/rpc";
import type { RoomPeer } from "../../../shared/remote/room";
import type { RemoteInboxItem } from "../agent-sessions/inbox";
import { remoteDisplayName } from "../remote/display-name";
import { remoteAgentSession } from "./remote-session-tree";

export interface RemoteInboxSource {
  readonly peer: RoomPeer;
  readonly workspaces: readonly RemoteWorkspace[];
  readonly sessions: readonly RemoteSession[];
  readonly consents: readonly RemoteConsent[];
}

export function remoteInboxItems(
  accountKey: string,
  sources: readonly RemoteInboxSource[],
  titleOf: (consent: RemoteConsent) => string,
): RemoteInboxItem[] {
  return sources.flatMap(({ peer, workspaces, sessions, consents }) => {
    const place = (workspaceId: string) => {
      const workspace = workspaces.find(({ id }) => id === workspaceId);
      const parent = workspaces.find(({ id }) => id === workspace?.parentId);
      return { accountKey, peer, workspace, parent };
    };
    const asked = consents.map((consent): RemoteInboxItem => {
      const title = titleOf(consent);
      const asker = sessions.find(
        ({ workspaceId, tabId }) =>
          !consent.from.device &&
          workspaceId === consent.from.workspaceId &&
          tabId === consent.from.tabId,
      );
      return {
        session: {
          key: JSON.stringify(["consent", peer.id, consent.id]),
          workspaceId: consent.workspaceId,
          tabId: consent.id,
          title,
          kind: asker?.kind ?? "terminal",
          agent: asker?.agent ?? asker?.kind ?? remoteDisplayName(consent.from.name),
          state: "permissionPending",
          phase: "attention",
          estimated: false,
          since: consent.at,
          message: title,
          prompt: undefined,
        },
        remote: place(consent.workspaceId),
      };
    });
    const waiting = sessions.flatMap((listed): RemoteInboxItem[] => {
      const session = remoteAgentSession(peer.id, listed);
      return session.phase === "attention" || session.phase === "done"
        ? [{ session, remote: { ...place(listed.workspaceId), listed } }]
        : [];
    });
    return [...asked, ...waiting];
  });
}
