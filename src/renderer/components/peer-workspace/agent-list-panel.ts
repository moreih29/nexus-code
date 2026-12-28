import type { PeerWorkspace } from "../../../shared/fs/peer-url";
import { peerTargetId, usePeerWorkspaceStore } from "../../state/stores/peer-workspace";
import { useUIStore } from "../../state/stores/ui";

export function showPeerAgentList(target: PeerWorkspace): void {
  usePeerWorkspaceStore.getState().setFilesMode(peerTargetId(target), "agents");
  useUIStore.getState().setPanelHidden("files", false);
}
