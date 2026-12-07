import type { ReactNode } from "react";
import type { RemoteConsent } from "../../../../packages/remote-protocol/src/rpc";
import { shortId } from "../../../shared/util/short-id";
import type { SessionsList } from "../../services/remote/room";
import { ConsentPages, PeerConsentCard } from "./remote-consents";

export function paneConsentCards(
  consents: readonly RemoteConsent[],
  {
    controls,
    deviceId,
    workspaceId,
    tabId,
    device,
    list,
  }: {
    controls: boolean;
    deviceId: string;
    workspaceId: string;
    tabId: string;
    device: string;
    list: SessionsList | undefined;
  },
): ReactNode {
  if (consents.length === 0) return null;
  return (
    <ConsentPages place={JSON.stringify(["pane", deviceId, workspaceId, tabId])}>
      {consents.map((consent) => (
        <PeerConsentCard
          key={consent.id}
          consent={controls ? consent : { ...consent, answerable: false }}
          deviceId={deviceId}
          device={device}
          sessions={list?.sessions}
          workspaceName={
            list?.workspaces.find((workspace) => workspace.id === consent.workspaceId)?.name ??
            shortId(consent.workspaceId)
          }
        />
      ))}
    </ConsentPages>
  );
}
