import type { RemoteWorkspace } from "../../../../packages/remote-protocol/src/rpc";
import type { RoomPeer } from "../../../shared/remote/room";
import { toWorkspaceColor } from "../../../shared/types/workspace-color";
import { remoteWorkspaceColor } from "../../services/agent-view/agents";
import { peerServes } from "../../services/remote/room";
import { WorkspaceEditMenu } from "../workbench/workspace-menu";
import { EditableWorkspaceHeading } from "./editable-workspace-heading";
import { editPeerWorkspace } from "./remote-session-actions";
import {
  WorkspaceHeading,
  type WorkspaceHeadingFacts,
  type WorkspaceHeadingState,
} from "./workspace-heading";

export function RemoteWorkspaceHeading({
  peer,
  workspace,
  state,
  facts,
}: {
  peer: RoomPeer;
  workspace: RemoteWorkspace | undefined;
  state: WorkspaceHeadingState;
  facts: WorkspaceHeadingFacts;
}) {
  if (!workspace || state.worktree || !peerServes(peer, "workspace.edit")) {
    return (
      <WorkspaceHeading
        {...state}
        {...facts}
        color={workspace && !state.worktree ? remoteWorkspaceColor(workspace) : undefined}
      />
    );
  }
  const editable = {
    id: workspace.id,
    name: facts.name,
    color: toWorkspaceColor(workspace.color),
    pinned: workspace.pinned === true,
  };
  return (
    <EditableWorkspaceHeading
      workspace={editable}
      state={state}
      facts={facts}
      update={(patch) => void editPeerWorkspace(peer.id, workspace.id, patch)}
      renderMenu={(actions) => (
        <WorkspaceEditMenu pinned={editable.pinned} color={editable.color} {...actions} />
      )}
    />
  );
}
