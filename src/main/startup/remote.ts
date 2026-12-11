import { app, powerMonitor } from "electron";
import { DEFAULT_THEME } from "../../shared/design-tokens";
import { findProfile } from "../features/agent-profiles/connection-save";
import type { KeychainControl } from "../features/keychain/gate";
import { localClaude } from "../features/notes/summary-claude";
import type { registerRemoteChannel } from "../features/remote";
import { type SystemStatsSources, systemStats } from "../features/system-stats";
import type { WorkspaceManager } from "../features/workspace/manager";
import { isMac, isWindows } from "../infra/platform";
import type { StateService } from "../infra/storage/state-service";
import { live } from "../live";

export function remoteChannelOptions({
  keychain,
  stateService,
  workspaceManager,
  systemStatsSources,
}: {
  keychain: KeychainControl;
  stateService: StateService;
  workspaceManager: WorkspaceManager;
  systemStatsSources: SystemStatsSources;
}): Parameters<typeof registerRemoteChannel>[0] {
  const awayAfterSeconds = 30;
  let screenLocked = false;
  return {
    keychain,
    services: () => live.cliFeature?.services ?? null,
    allowControl: {
      get: () => stateService.getState().remoteControl ?? false,
      set: (allowed) => stateService.setState({ remoteControl: allowed }),
    },
    theme: () => stateService.getState().themePreference ?? DEFAULT_THEME,
    allowTerminal: {
      get: () => stateService.getState().remoteTerminalControl ?? false,
      set: (allowed) => stateService.setState({ remoteTerminalControl: allowed }),
    },
    legacyOutsideFiles: () => stateService.getState().remoteLegacyOutsideFiles ?? true,
    agents: {
      get: () => stateService.getState().remoteAgents ?? "ask",
      set: (policy) => stateService.setState({ remoteAgents: policy }),
    },
    phonePush: {
      get: () => stateService.getState().phonePush,
      set: (policy) => stateService.setState({ phonePush: policy }),
      activity: {
        away: () => screenLocked || powerMonitor.getSystemIdleTime() >= awayAfterSeconds,
        onScreenLockChanged:
          isMac() || isWindows()
            ? (listener) => {
                screenLocked = powerMonitor.getSystemIdleState(awayAfterSeconds) === "locked";
                const lock = () => {
                  screenLocked = true;
                  listener();
                };
                const unlock = () => {
                  screenLocked = false;
                  listener();
                };
                powerMonitor.on("lock-screen", lock);
                powerMonitor.on("unlock-screen", unlock);
                return () => {
                  powerMonitor.removeListener("lock-screen", lock);
                  powerMonitor.removeListener("unlock-screen", unlock);
                };
              }
            : undefined,
      },
    },
    gitStatus: async (workspaceId) => {
      const repository = await live.gitRegistry?.getOrDetect(workspaceId);
      return repository ? repository.status() : null;
    },
    fs: (workspaceId) => workspaceManager.getFs(workspaceId),
    stats: (workspaceId) => systemStats(systemStatsSources, workspaceId),
    repository: async (workspaceId) => (await live.gitRegistry?.getOrDetect(workspaceId)) ?? null,
    noteFile: async (workspaceId, noteId, src) => {
      if (!live.notesFeature) throw new Error("notes are not ready");
      return live.notesFeature.store.readAsset(
        live.notesFeature.locationOf(workspaceId),
        noteId,
        src,
      );
    },
    notes: {
      list: async (workspaceId) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.store.list(live.notesFeature.locationOf(workspaceId));
      },
      attach: async (workspaceId, noteId, bytes, ext, name) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.attachPhoto(workspaceId, noteId, bytes, ext, name);
      },
      recording: () => live.notesFeature?.recording(),
    },
    voiceNames: () => stateService.getState().voiceSendNames ?? false,
    voiceCollect: {
      enabled: () => stateService.getState().voiceTermCollect ?? false,
      settings: () => stateService.getState().voiceCollectAgent,
      profile: (id) => findProfile(stateService, id),
      claude: localClaude({
        userData: app.getPath("userData"),
        connectionKey: async (id, target) => live.profileConnectionKeys?.get(id, target),
      }),
    },
  };
}
