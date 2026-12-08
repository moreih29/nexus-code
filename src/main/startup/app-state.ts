import type { createLogger } from "../../shared/log/main";
import type { registerAppStateChannel } from "../features/app-state";
import { updateBrowserKeybindings } from "../features/browser/keyboard";
import { editorTabFiles, keepPickedNetworkFilesOpenIn } from "../features/fs/outside-grants";
import { installAppMenu } from "../features/menu";
import { updateTitleBarOverlays } from "../features/window";
import type { WorkspaceManager } from "../features/workspace/manager";
import { getMainI18n, getMainT } from "../i18n";
import { broadcast } from "../infra/ipc-router/index";
import type { StateService } from "../infra/storage/state-service";
import { live } from "../live";

export function appStateHooks({
  stateService,
  workspaceManager,
  logger,
  agentProfilesChanged,
}: {
  stateService: StateService;
  workspaceManager: WorkspaceManager;
  logger: ReturnType<typeof createLogger>;
  agentProfilesChanged: (connectionChangedProfileId?: string) => void;
}): Parameters<typeof registerAppStateChannel>[1] {
  return {
    listWorkspaces: () => workspaceManager.list(),
    onLayoutsChanged: (state) =>
      keepPickedNetworkFilesOpenIn(editorTabFiles(state.layoutByWorkspace)),
    onLanguageChanged(language) {
      void getMainI18n()
        .changeLanguage(language)
        .catch((err: unknown) => {
          logger.error(`i18n changeLanguage failed (${String(err)})`, {
            correlationId: language,
          });
        })
        .finally(() => {
          installAppMenu({
            onCheckForUpdates: () => {
              live.updatesHandle?.checkManual();
            },
            t: getMainT(),
            keybindingOverrides: stateService.getState().keybindingOverrides,
          });
          broadcast("appState", "languageChanged", { language });
        });
    },

    onKeybindingsChanged(overrides) {
      installAppMenu({
        onCheckForUpdates: () => {
          live.updatesHandle?.checkManual();
        },
        t: getMainT(),
        keybindingOverrides: overrides,
      });
      broadcast("appState", "keybindingsChanged", { overrides });
      updateBrowserKeybindings(overrides);
    },

    onEditorKeybindingsChanged(overrides) {
      broadcast("appState", "editorKeybindingsChanged", { overrides });
    },

    onTerminalShellsChanged() {
      const { terminalShell, terminalShells } = stateService.getState();
      broadcast("appState", "terminalShellsChanged", {
        ...(terminalShell !== undefined ? { shell: terminalShell } : {}),
        customShells: terminalShells ?? [],
      });
    },

    onAgentProfilesChanged: agentProfilesChanged,

    onThemeChanged(theme) {
      updateTitleBarOverlays(theme);
      live.remote?.themeChanged();
    },
  };
}
