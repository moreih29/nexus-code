import { powerMonitor } from "electron";
import { DEFAULT_THEME } from "../../shared/design-tokens";
import type { KeychainControl } from "../features/keychain/gate";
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
      if (!(await workspaceManager.peekAgentChannel(workspaceId)))
        throw new Error("the workspace is not connected");
      const repository = await live.gitRegistry?.getOrDetect(workspaceId);
      return repository ? repository.status() : null;
    },
    fs: (workspaceId) => workspaceManager.getFs(workspaceId),
    stats: (workspaceId) => systemStats(systemStatsSources, workspaceId),
    repository: async (workspaceId) => (await live.gitRegistry?.getOrDetect(workspaceId)) ?? null,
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
      create: async (workspaceId, title, key) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.create(workspaceId, title, key);
      },
      addRecording: async (workspaceId, noteId, recording) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        await live.notesFeature.addRecording(workspaceId, noteId, recording);
      },
      recordingLines: async (workspaceId, noteId, recordingId) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.recordingLines(workspaceId, noteId, recordingId);
      },
      addTakeAudio: async (workspaceId, noteId, part) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.addTakeAudio(workspaceId, noteId, part);
      },
      remove: async (workspaceId, noteId) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        await live.notesFeature.remove(workspaceId, noteId);
      },
    },
  };
}
