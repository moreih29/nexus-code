import { withInstruction } from "../../shared/chat/instructions";
import { broadcast } from "../infra/ipc-router/index";
import type { StateService } from "../infra/storage/state-service";

export function forgetWorkspaceState(stateService: StateService, removedWorkspaceId: string): void {
  const forwardBroadcast = broadcast;
  const currentState = stateService.getState();
  if (currentState.cliPreallowedWorkspaces.includes(removedWorkspaceId)) {
    stateService.setState({
      cliPreallowedWorkspaces: currentState.cliPreallowedWorkspaces.filter(
        (id) => id !== removedWorkspaceId,
      ),
    });
  }
  const { agentInstructions, chatInstructionHistory, claudeInstructionDigests } = currentState;
  if (agentInstructions?.workspaces?.[removedWorkspaceId] !== undefined) {
    const config = withInstruction(agentInstructions, {
      scope: { kind: "workspace", id: removedWorkspaceId },
      text: "",
    });
    stateService.setState({ agentInstructions: config });
    forwardBroadcast("appState", "agentInstructionsChanged", { config });
  }
  if (chatInstructionHistory?.[removedWorkspaceId]) {
    const { [removedWorkspaceId]: _removed, ...history } = chatInstructionHistory;
    stateService.setState({ chatInstructionHistory: history });
    forwardBroadcast("appState", "chatInstructionHistoryChanged", history);
  }
  if (claudeInstructionDigests?.[removedWorkspaceId]) {
    const { [removedWorkspaceId]: _removed, ...digests } = claudeInstructionDigests;
    stateService.setState({ claudeInstructionDigests: digests });
  }
  const currentLspMap = currentState.lspDisabledLanguagesByWorkspace ?? {};
  if (currentLspMap[removedWorkspaceId] !== undefined) {
    const { [removedWorkspaceId]: _removed, ...rest } = currentLspMap;
    stateService.setState({ lspDisabledLanguagesByWorkspace: rest });
  }
  const currentViews = currentState.agentListViewByWorkspace ?? {};
  if (currentViews[removedWorkspaceId] !== undefined) {
    const { [removedWorkspaceId]: _removedView, ...restViews } = currentViews;
    stateService.setState({ agentListViewByWorkspace: restViews });
  }
  const currentModes = currentState.filesPanelModeByWorkspace ?? {};
  if (currentModes[removedWorkspaceId] !== undefined) {
    const { [removedWorkspaceId]: _removedMode, ...restModes } = currentModes;
    stateService.setState({ filesPanelModeByWorkspace: restModes });
  }
  const unfoldedTasks = currentState.agentListUnfoldedTasks ?? [];
  if (unfoldedTasks.includes(removedWorkspaceId)) {
    stateService.setState({
      agentListUnfoldedTasks: unfoldedTasks.filter((id) => id !== removedWorkspaceId),
    });
  }
}
