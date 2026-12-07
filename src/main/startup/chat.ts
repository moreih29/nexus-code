import { EMPTY_INSTRUCTIONS } from "../../shared/chat/instructions";
import { findProfile, listProfiles } from "../features/agent-profiles";
import { instructionsFor } from "../features/chat/instructions";
import type { registerChatChannel } from "../features/chat/ipc";
import { createPromptFiles } from "../features/chat/prompt-files";
import type { setupClaudeFeature } from "../features/claude/index";
import { installWindowsAgentFiles } from "../features/pty/windows-shell-shim";
import type { WorkspaceManager } from "../features/workspace/manager";
import { isWindows } from "../infra/platform";
import type { StateService } from "../infra/storage/state-service";
import { live } from "../live";

export function chatChannelOptions({
  workspaceManager,
  stateService,
  claudeSetup,
}: {
  workspaceManager: WorkspaceManager;
  stateService: StateService;
  claudeSetup: ReturnType<typeof setupClaudeFeature>;
}): Parameters<typeof registerChatChannel>[0] {
  return {
    workspaceManager,
    knownChatTabs: (workspaceId) =>
      (stateService.getState().layoutByWorkspace?.[workspaceId]?.tabs ?? [])
        .filter((tab) => tab.type === "claude" || tab.type === "codex")
        .map((tab) => tab.id),
    agentContext: (workspaceId, tabId, session) =>
      live.cliFeature?.agentContextForChat(workspaceId, tabId, session),
    instructions: (workspaceId, profile, session) =>
      instructionsFor(
        stateService.getState().agentInstructions ?? EMPTY_INSTRUCTIONS,
        profile,
        workspaceId,
        workspaceManager.list(),
        session,
      ),
    claudeInstructionDigests: {
      get: (workspaceId, sessionId) =>
        stateService.getState().claudeInstructionDigests?.[workspaceId]?.[sessionId],
      save: (workspaceId, sessionId, digest) => {
        const saved = stateService.getState().claudeInstructionDigests;
        stateService.setState({
          claudeInstructionDigests: {
            ...saved,
            [workspaceId]: { ...saved?.[workspaceId], [sessionId]: digest },
          },
        });
      },
    },
    ...(isWindows() ? { promptFiles: createPromptFiles() } : {}),
    attachCleanups: {
      add: (host, workspaceId) => {
        const waiting = stateService.getState().attachCleanups ?? [];
        if (waiting.some((entry) => entry.host === host && entry.workspaceId === workspaceId))
          return;
        stateService.setState({
          attachCleanups: [...waiting, { host, workspaceId }].slice(-200),
        });
      },
      waiting: (host) =>
        (stateService.getState().attachCleanups ?? [])
          .filter((entry) => entry.host === host)
          .map((entry) => entry.workspaceId),
      remove: (host, workspaceId) => {
        const waiting = stateService.getState().attachCleanups ?? [];
        const rest = waiting.filter(
          (entry) => entry.host !== host || entry.workspaceId !== workspaceId,
        );
        if (rest.length === waiting.length) return;
        stateService.setState({ attachCleanups: rest.length > 0 ? rest : undefined });
      },
    },
    savedClaudeInstructions: (workspaceId, tabId) => {
      const tab = stateService
        .getState()
        .layoutByWorkspace?.[workspaceId]?.tabs.find(({ id }) => id === tabId);
      return tab?.type === "claude" ? tab.props : undefined;
    },
    profile: (id) => findProfile(stateService, id),
    profiles: () => listProfiles(stateService),
    connectionKey: async (id, target) => live.profileConnectionKeys?.get(id, target),
    ...(isWindows() ? { windowsAgentFiles: installWindowsAgentFiles } : {}),
    onTurnResult: claudeSetup.noteTurnResult,
    onTaskEvent: (workspaceId, tabId, message) =>
      claudeSetup.activity.noteTask(workspaceId, tabId, message),
    onProgramExit: (workspaceId, tabId) => claudeSetup.noteProgramExit(workspaceId, tabId),
    printRunSource: (workspaceId, tabId, runId) =>
      claudeSetup.activity.printRunSource(workspaceId, tabId, runId),
  };
}
