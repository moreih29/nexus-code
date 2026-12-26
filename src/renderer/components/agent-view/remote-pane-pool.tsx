import { useState } from "react";
import { createPortal } from "react-dom";
import { parseRemoteFileKey } from "../../../shared/fs/remote-file-key";
import { Grid, type SplitNode } from "../../engine";
import { isRemoteKey } from "../../services/agent-view/layout";
import { PeerWatching } from "../../services/remote/peer-workspace";
import { useRemoteTarget } from "../../state/stores/remote-view";
import { usePortalPlace } from "../workspace/content/move-portal-target";
import { AGENT_VIEW_SLOTS, useSlotElement } from "../workspace/content/slot-registry";
import { useViewPark } from "../workspace/content/view-park";
import { RemoteFilePane } from "./remote-file-pane";
import { RemoteSessionPane } from "./remote-pane";

export function RemotePanePool({ root, shown }: { root: SplitNode; shown: boolean }) {
  return Grid.allLeaves(root).flatMap((leaf) =>
    leaf.tabIds
      .filter((key) => isRemoteKey(key) || parseRemoteFileKey(key) !== null)
      .map((key) => (
        <RemotePaneHost
          key={key}
          paneKey={key}
          leafId={leaf.id}
          front={key === leaf.activeTabId}
          viewShown={shown}
        />
      )),
  );
}

function RemotePaneHost({
  paneKey,
  leafId,
  front,
  viewShown,
}: {
  paneKey: string;
  leafId: string;
  front: boolean;
  viewShown: boolean;
}) {
  const slot = useSlotElement(AGENT_VIEW_SLOTS, leafId);
  const park = useViewPark();
  const portalTarget = usePortalPlace(front ? (slot ?? park) : park);
  const visible = front && viewShown;
  return createPortal(
    isRemoteKey(paneKey) ? (
      <RemoteSession sessionKey={paneKey} visible={visible} />
    ) : (
      <RemoteFile fileKey={paneKey} visible={visible} />
    ),
    portalTarget,
  );
}

function RemoteSession({ sessionKey, visible }: { sessionKey: string; visible: boolean }) {
  const target = useRemoteTarget(sessionKey);
  return target && <RemoteSessionPane target={target} visible={visible} />;
}

function RemoteFile({ fileKey, visible }: { fileKey: string; visible: boolean }) {
  const [visited, setVisited] = useState(visible);
  if (visible && !visited) setVisited(true);
  const file = parseRemoteFileKey(fileKey);
  if (!file || !visited) return null;
  return (
    <PeerWatching.Provider value={visible}>
      <RemoteFilePane file={file} />
    </PeerWatching.Provider>
  );
}
