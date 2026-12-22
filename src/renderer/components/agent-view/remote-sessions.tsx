import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type RemoteAccountState, SIGNUP_FAILURES } from "../../../shared/remote/account";
import type { RoomPeer, RoomState } from "../../../shared/remote/room";
import { useBannerDismissal } from "../../hooks/use-banner-dismissal";
import { movePeer, orderPeers } from "../../services/agent-view/order";
import { type RemoteResults, useRemoteResults } from "../../services/agent-view/remote-results";
import { remoteAccountKey, useRemoteAccount } from "../../services/remote/account";
import { remoteDisplayName } from "../../services/remote/display-name";
import {
  offlinePeers,
  peerServes,
  peerSpeaks,
  type SessionsList,
  servingPeers,
  usePeerSessions,
  useRemoteRoom,
  useShownRoom,
} from "../../services/remote/room";
import { useAgentViewStore } from "../../state/stores/agent-view";
import { useSettingsUIStore } from "../../state/stores/settings-ui";
import { cn } from "../../utils/cn";
import { OutdatedLine, ReplacedLine } from "../settings/panels/remote-outdated";
import { type ShownSignInFailure, SignInNotice } from "../settings/panels/sign-in-notice";
import { BannerDismissButton } from "../ui/banner";
import { Button } from "../ui/button";
import { RemoteAddWorkspaceDialog } from "./remote-add-workspace-dialog";
import {
  hasPeerActions,
  OfflinePeer,
  PEER_ACTION_CAPABILITIES,
  type PeerAction,
  RemotePeerActions,
} from "./remote-peer-actions";
import { PeerGroup } from "./remote-peer-group";
import type { PeerDrag, PeerReorder } from "./remote-peer-header";
import { RemoteProfilesUsageDialog } from "./remote-profiles-usage-dialog";
import type { RemoteTreeNavigation } from "./remote-session-branch";
import {
  FAILURE_SCHEMA,
  type RemoteStatusSource,
  remoteSessionMatches,
} from "./remote-session-lists";

type RenderStatus = (sources: readonly RemoteStatusSource[], results: RemoteResults) => ReactNode;
type RenderWorkspaces = (remoteMatches: boolean) => ReactNode;

export function RemoteSessions({
  query,
  shown = true,
  renderStatus,
  renderWorkspaces,
}: {
  query: string;
  shown?: boolean;
  renderStatus?: RenderStatus;
  renderWorkspaces?: RenderWorkspaces;
}) {
  const account = useRemoteAccount();
  const accountKey = remoteAccountKey(account);
  return (
    <AccountRemoteSessions
      key={accountKey}
      accountKey={accountKey}
      selfId={account?.status === "signed-in" ? account.device.id : undefined}
      signedOut={account?.status === "signed-out" ? account : undefined}
      query={query}
      shown={shown}
      renderStatus={renderStatus}
      renderWorkspaces={renderWorkspaces}
    />
  );
}

const NOTICE_FAILURES: readonly ShownSignInFailure[] = [...SIGNUP_FAILURES, "not_invited"];

function SignInLink() {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      variant="link"
      size="sm"
      className="h-6 px-0 text-app-micro"
      onClick={() => useSettingsUIStore.getState().openSettingsAt("remote")}
    >
      {t("voice.signIn")}
    </Button>
  );
}

function AccountRemoteSessions({
  accountKey,
  selfId,
  signedOut,
  query,
  shown,
  renderStatus,
  renderWorkspaces,
}: {
  accountKey: string | null;
  selfId?: string;
  signedOut: Extract<RemoteAccountState, { status: "signed-out" }> | undefined;
  query: string;
  shown: boolean;
  renderStatus?: RenderStatus;
  renderWorkspaces?: RenderWorkspaces;
}) {
  const { t } = useTranslation(["common", "settings"]);
  const room = useRemoteRoom();
  const seen = useShownRoom(room);
  const roomStatus = seen?.status;
  const outdated = roomStatus === "outdated";
  const replaced = roomStatus === "replaced";
  const signInFailure = NOTICE_FAILURES.find((failure) => failure === signedOut?.failure);
  const signInNotice = useBannerDismissal(
    ["remote-sessions-sign-in"],
    signedOut ? [signInFailure ?? true] : undefined,
    true,
  );
  const outdatedNotice = useBannerDismissal(
    ["remote-sessions-outdated"],
    outdated ? [true] : undefined,
    true,
  );
  const peerOrderAccount = useAgentViewStore((s) => s.peerOrderAccount);
  const peerOrder = useAgentViewStore((s) =>
    s.peerOrder?.accountKey === accountKey ? s.peerOrder.ids : undefined,
  );
  const [drag, setDrag] = useState<PeerDrag | null>(null);
  const [dialog, setDialog] = useState<{ peer: RoomPeer; action: PeerAction } | null>(null);
  const dialogPeer = room?.peers.find((peer) => peer.id === dialog?.peer.id);
  const dialogOnline = room?.status === "online" && dialogPeer?.online === true;
  const dialogServed =
    dialog !== null && peerServes(dialogPeer, PEER_ACTION_CAPABILITIES[dialog.action]);
  const lastOnline = useRef<RoomState | null>(null);
  const roomOnline = room?.status === "online";
  const connected = roomStatus === "online";
  const connecting = roomStatus === "connecting" || roomStatus === "waiting";
  useEffect(() => {
    if (roomOnline) lastOnline.current = seen;
  }, [roomOnline, seen]);
  const navigation = useMemo<RemoteTreeNavigation>(
    () => ({
      selfId,
      peers: new Map(room?.peers.map((peer) => [peer.id, peer])),
      connected: room?.status === "online",
    }),
    [room, selfId],
  );
  const displayedRoom =
    connected && (roomOnline || (seen?.peers.length ?? 0) > 0)
      ? seen
      : (lastOnline.current ?? seen);
  const searching = query.trim() !== "";
  const away = searching ? [] : orderPeers(offlinePeers(displayedRoom), peerOrder);
  const online = servingPeers(room);
  const lists = usePeerSessions(
    online.map((peer) => peer.id),
    shown,
  );
  const listingFor = (id: string) => (Object.hasOwn(lists, id) ? lists[id] : undefined);
  const results = useRemoteResults(online, shown, accountKey);
  const listedPeers = orderPeers(servingPeers(displayedRoom), peerOrder).filter(
    (peer) => connected || listingFor(peer.id)?.status === "ready",
  );
  const displayList = (peer: RoomPeer, list: SessionsList): SessionsList => ({
    ...list,
    sessions: list.sessions.map((session) =>
      results.session(
        peer.id,
        session,
        peerSpeaks(peer, FAILURE_SCHEMA),
        peerServes(peer, "sessions.markSeen"),
      ),
    ),
  });
  const statusGroups = renderStatus?.(
    connected && accountKey !== null
      ? listedPeers.flatMap((peer) => {
          const listing = listingFor(peer.id);
          return listing?.status === "ready"
            ? [{ peer, list: displayList(peer, listing.list), navigation }]
            : [];
        })
      : [],
    results,
  );
  const peers = searching
    ? listedPeers.filter((peer) => {
        const sessions = listingFor(peer.id);
        return (
          sessions?.status === "ready" &&
          sessions.list.sessions.some((session) => remoteSessionMatches(session, query))
        );
      })
    : listedPeers;
  const shownPeers = new Set(peers.map((peer) => peer.id));
  const actionFor = (peer: RoomPeer) =>
    roomOnline && navigation.peers.get(peer.id)?.online && hasPeerActions(peer)
      ? (action: PeerAction) => setDialog({ peer, action })
      : undefined;
  const statusPeers = renderStatus
    ? listedPeers.flatMap((peer) => {
        const onAction = shownPeers.has(peer.id) ? actionFor(peer) : undefined;
        const unavailable = listingFor(peer.id)?.status === "unavailable";
        return onAction || unavailable ? [{ peer, onAction, unavailable }] : [];
      })
    : [];
  const canReorder =
    !renderStatus &&
    !searching &&
    accountKey !== null &&
    accountKey === peerOrderAccount &&
    online.length > 1;
  useEffect(() => {
    if (!canReorder) setDrag(null);
  }, [canReorder]);
  const dialogs = (
    <>
      {dialog?.action === "workspace" && accountKey !== null && (
        <RemoteAddWorkspaceDialog
          key={dialog.peer.id}
          peer={dialogPeer ?? dialog.peer}
          accountKey={accountKey}
          online={dialogOnline}
          served={dialogServed}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.action === "usage" && (
        <RemoteProfilesUsageDialog
          key={dialog.peer.id}
          peer={dialogPeer ?? dialog.peer}
          online={dialogOnline}
          served={dialogServed}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
  const showSection =
    !(!renderStatus && searching && peers.length === 0) &&
    (signedOut
      ? !((!renderStatus && searching) || signInNotice.dismissed)
      : outdated
        ? !outdatedNotice.dismissed
        : accountKey !== null &&
          (connected || connecting || replaced) &&
          (!renderStatus || !connected || statusPeers.length > 0));
  const status = !connected
    ? roomStatus === "waiting" || lastOnline.current
      ? t("agentView.remote.reconnecting")
      : t("agentView.remote.connecting")
    : !renderStatus && peers.length === 0 && away.length === 0
      ? t("agentView.remote.noComputers")
      : null;
  const ids = canReorder ? orderPeers(online, peerOrder).map((peer) => peer.id) : [];
  const reorder: PeerReorder | undefined = canReorder
    ? {
        ids,
        drag,
        setDrag,
        move(moved, target, edge) {
          const view = useAgentViewStore.getState();
          const next = movePeer(
            room?.peers ?? [],
            view.peerOrder?.ids ?? [],
            ids,
            moved,
            target,
            edge,
          );
          view.setPeerOrder(accountKey, next);
        },
      }
    : undefined;
  return (
    <>
      {renderWorkspaces?.(searching && showSection && !signedOut && !outdated && peers.length > 0)}
      {statusGroups}
      {showSection && (
        <section
          className="mt-3 flex flex-col gap-0.5 border-t border-border pt-3"
          data-testid="remote-sessions"
        >
          {(!renderStatus ||
            !connected ||
            signedOut ||
            statusPeers.some(({ onAction }) => onAction)) && (
            <h3 className="px-2 pb-1 text-app-label uppercase text-muted-foreground">
              {t("agentView.remote.title")}
            </h3>
          )}
          {signedOut && signInFailure ? (
            <div className="px-2 py-1">
              <SignInNotice
                compact
                failure={signInFailure}
                actions={<SignInLink />}
                dismiss={<BannerDismissButton dismiss={signInNotice.dismiss} className="-my-0.5" />}
              />
            </div>
          ) : signedOut ? (
            <div className="flex items-center gap-1.5 px-2 py-1">
              <span className="min-w-0 flex-1 break-keep text-app-ui-sm text-muted-foreground">
                {t("agentView.remote.needsSignIn")}
              </span>
              <SignInLink />
              <BannerDismissButton dismiss={signInNotice.dismiss} />
            </div>
          ) : outdated ? (
            <OutdatedLine dismiss={outdatedNotice.dismiss} />
          ) : replaced ? (
            <ReplacedLine />
          ) : (
            <>
              {status && (
                <p role="status" className="px-2 py-1 text-app-ui-sm text-muted-foreground">
                  {status}
                </p>
              )}
              {statusPeers.map(({ peer, onAction, unavailable }) => (
                <div key={peer.id} className="flex items-center gap-1 px-2 py-1">
                  <span
                    role={unavailable ? "status" : undefined}
                    className="min-w-0 flex-1 truncate text-app-ui-sm text-muted-foreground"
                  >
                    {remoteDisplayName(peer.name)}
                    {unavailable && <> · {t("agentView.remote.unavailable")}</>}
                  </span>
                  {onAction && <RemotePeerActions peer={peer} onAction={onAction} />}
                </div>
              ))}
              {!renderStatus && (
                <div
                  inert={!connected}
                  className={cn(
                    "flex flex-col divide-y divide-border [&>*]:py-1.5 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0",
                    !connected && "opacity-60",
                  )}
                >
                  {peers.map((peer) => (
                    <PeerGroup
                      key={peer.id}
                      peer={peer}
                      sessions={listingFor(peer.id)}
                      results={results}
                      navigation={navigation}
                      query={query}
                      reorder={reorder?.ids.includes(peer.id) ? reorder : undefined}
                      onPeerAction={actionFor(peer)}
                    />
                  ))}
                  {away.map((peer) => (
                    <OfflinePeer key={peer.id} peer={peer} />
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      )}
      {dialogs}
    </>
  );
}
