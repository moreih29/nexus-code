import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { sameItems } from "../../services/agent-sessions/inbox";
import { remoteInboxItems } from "../../services/agent-view/remote-inbox";
import { useRemoteResults } from "../../services/agent-view/remote-results";
import { remoteAccountKey, useRemoteAccount } from "../../services/remote/account";
import {
  servingPeers,
  usePeerSessions,
  useRemoteRoom,
  useShownRoom,
} from "../../services/remote/room";
import { useRemoteInboxStore } from "../../state/stores/remote-inbox";
import { consentTitleOf } from "../cli/consent-dialog";
import { consentHeadlineOf, useConsentIsPending } from "./remote-consents";
import { listedByDefault, shownSessions } from "./remote-session-lists";

export function RemoteInboxSync() {
  const { t } = useTranslation("settings");
  const accountKey = remoteAccountKey(useRemoteAccount());
  const room = useRemoteRoom();
  const shownRoom = useShownRoom(room);
  const online = accountKey === null ? [] : servingPeers(room);
  const lists = usePeerSessions(
    online.map(({ id }) => id),
    true,
  );
  const results = useRemoteResults(online, true, accountKey);
  const pending = useConsentIsPending();
  const items =
    accountKey === null
      ? []
      : remoteInboxItems(
          accountKey,
          servingPeers(shownRoom).flatMap((peer) => {
            const listing = Object.hasOwn(lists, peer.id) ? lists[peer.id] : undefined;
            if (listing?.status !== "ready") return [];
            const { workspaces, sessions, consents = [] } = listing.list;
            return [
              {
                peer,
                workspaces,
                sessions: shownSessions(results, peer, sessions.filter(listedByDefault)),
                consents: consents.filter(({ id }) => pending(peer.id, id)),
              },
            ];
          }),
          ({ change, from }) =>
            consentHeadlineOf(t, change, t(consentTitleOf(change.kind, Boolean(from.device)))),
        );
  useEffect(() =>
    useRemoteInboxStore.setState((now) => ({
      items: sameItems(now.items, items) ? now.items : items,
      results,
    })),
  );
  useEffect(() => () => useRemoteInboxStore.setState({ items: [], results: null }), []);
  return null;
}
