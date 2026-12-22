import { asTaskAgent, chatAgentOf, DEFAULT_TASK_AGENT } from "../../shared/sessions/task-agent";
import type { setupClaudeFeature } from "../features/claude/index";
import type { PtyChannelOptions } from "../features/pty/ipc";
import { installWindowsAgentFiles } from "../features/pty/windows-shell-shim";
import { isWindows } from "../infra/platform";
import { live } from "../live";
import type { MainContext } from "./context";

export function ptyChannelOptions(
  ctx: MainContext,
  claudeSetup: ReturnType<typeof setupClaudeFeature>,
  given: Pick<PtyChannelOptions, "agentHost" | "notificationsEnabled" | "ports" | "forwards">,
): PtyChannelOptions {
  const { stateService, workspaceManager } = ctx;
  return {
    ...given,
    workspaceManager,
    isActiveTab: claudeSetup.isActiveTab,
    onInput: (workspaceId, tabId, data) => {
      claudeSetup.noteInput(workspaceId, tabId, data);
      live.cliFeature?.noteInput(workspaceId, tabId);
    },
    onResize: (workspaceId, tabId) => live.cliFeature?.noteResize(workspaceId, tabId),
    profileEnv: async (workspaceId, profileId) =>
      (await live.chatHost?.terminalProfileEnv(
        workspaceId,
        profileId,
        chatAgentOf(asTaskAgent(stateService.getState().taskAgent) ?? DEFAULT_TASK_AGENT),
      )) ?? null,
    getDefaultShell: () => stateService.getState().terminalShell,
    getCustomShells: () => stateService.getState().terminalShells,
    ...(isWindows() ? { windowsAgentFiles: installWindowsAgentFiles } : {}),
  };
}
