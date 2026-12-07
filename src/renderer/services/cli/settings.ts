import { ipcCallResult, unwrapIpcResult } from "@/ipc/client";
import { checkForUpdates } from "@/services/updates/operations";
import { saveInstructionEdits, useAgentInstructionsStore } from "@/state/stores/agent-instructions";
import { resolveWorkspaceProfile, useAgentProfilesStore } from "@/state/stores/agent-profiles";
import { useLspSettingsStore } from "@/state/stores/lsp-settings";
import { useLspStatusStore } from "@/state/stores/lsp-status";
import { useUpdatesStore } from "@/state/stores/updates";
import { useWorkspacesStore } from "@/state/stores/workspaces";
import { profilesOf } from "../../../shared/agent-profiles/profiles";
import {
  mergeAgentInstructions,
  persistentInstructionLayers,
  workspaceInstructionTarget,
} from "../../../shared/chat/instructions";
import {
  lspPathSetting,
  parseSettingValue,
  settingAskingToTurnOn,
} from "../../../shared/cli/settings";
import type { CliSettingInfo } from "../../../shared/cli/ui";
import { type CliUiHandler, UiRequestError } from "./handler";
import { DISPLAY_SETTINGS } from "./settings-display";
import { changeKeys, keyBindings } from "./settings-keys";
import { SERVICE_SETTINGS } from "./settings-services";
import type { CliSetting } from "./settings-support";

export type { CliSetting, CliSettingNow } from "./settings-support";

export const CLI_SETTINGS: readonly CliSetting[] = [...DISPLAY_SETTINGS, ...SERVICE_SETTINGS];

const UPDATE_CHECK_MS = 60_000;

function checked(timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let stop = () => {};
    const timer = setTimeout(() => {
      stop();
      resolve();
    }, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    stop = useUpdatesStore.subscribe(({ checking }) => {
      if (!checking) done();
    });
    if (!useUpdatesStore.getState().checking) done();
  });
}

export async function settingInfo(setting: CliSetting): Promise<CliSettingInfo> {
  const { value, changed, choices = setting.choices, unavailable } = await setting.get();
  return {
    key: setting.key,
    summary: setting.summary,
    type: setting.type,
    ...(choices ? { choices } : {}),
    ...(setting.min !== undefined ? { min: setting.min } : {}),
    ...(setting.max !== undefined ? { max: setting.max } : {}),
    value,
    changed,
    ...(setting.set ? {} : { readOnly: true }),
    ...(unavailable ? { unavailable } : {}),
  };
}

const named = (key: string) => (setting: CliSetting) =>
  setting.key.toLowerCase() === key.toLowerCase();

export const settingsHandlers: {
  "settings.instructions": CliUiHandler<"settings.instructions">;
  "settings.instructions.set": CliUiHandler<"settings.instructions.set">;
  "settings.keys": CliUiHandler<"settings.keys">;
  "settings.keys.set": CliUiHandler<"settings.keys.set">;
  "settings.lspStatus": CliUiHandler<"settings.lspStatus">;
  "settings.updateStatus": CliUiHandler<"settings.updateStatus">;
  "settings.updateCheck": CliUiHandler<"settings.updateCheck">;
  "settings.logsPath": CliUiHandler<"settings.logsPath">;
  "settings.list": CliUiHandler<"settings.list">;
  "settings.set": CliUiHandler<"settings.set">;
} = {
  "settings.instructions": async ({ workspaceId, agent, profileId }) => {
    const { workspaces } = useWorkspacesStore.getState();
    const workspace = workspaces.find((w) => w.id === workspaceId);
    if (!workspace) throw new UiRequestError("that workspace is gone");
    const profile =
      profileId === undefined
        ? resolveWorkspaceProfile(agent, workspace, workspaces).profile
        : profilesOf(useAgentProfilesStore.getState().config, agent).find(
            (p) => p.id === profileId,
          );
    if (!profile) throw new UiRequestError(`no ${agent} profile with id "${profileId}"`);
    const config = useAgentInstructionsStore.getState().config;
    const target = { agent, workspace: workspaceInstructionTarget(workspace, workspaces), profile };
    return {
      layers: persistentInstructionLayers(config, target),
      instructions: mergeAgentInstructions(config, target),
    };
  },
  "settings.instructions.set": async ({ scope, text }) => {
    if (
      scope.kind === "workspace" &&
      !useWorkspacesStore.getState().workspaces.some((workspace) => workspace.id === scope.id)
    )
      throw new UiRequestError("that workspace is gone");
    await saveInstructionEdits([{ scope, text }]);
    return {};
  },
  "settings.lspStatus": async ({ workspaceId }) => {
    const { enabled, maxActiveWorkspaces } = useLspSettingsStore.getState().settings;
    const { statuses } = useLspStatusStore.getState();
    return {
      enabled,
      maxActiveWorkspaces,
      servers: Object.values(statuses)
        .filter((server) => server.workspaceId === workspaceId)
        .map((server) => ({ language: server.languageId, state: server.state })),
    };
  },
  "settings.updateStatus": async () =>
    unwrapIpcResult(await ipcCallResult("updates", "getStatus", undefined)),
  "settings.updateCheck": async () => {
    checkForUpdates();
    await checked(UPDATE_CHECK_MS);
    const { status, progress } = useUpdatesStore.getState();
    return { status, progress };
  },
  "settings.logsPath": async () =>
    unwrapIpcResult(await ipcCallResult("system", "logsPath", undefined)),
  "settings.keys": async () => ({ bindings: keyBindings() }),
  "settings.keys.set": async ({ change }) => {
    const warnings = changeKeys(change);
    const bindings = keyBindings().filter(
      ({ command }) => change.command === undefined || command === change.command,
    );
    return { bindings, warnings };
  },
  "settings.list": async ({ key }) => ({
    settings: await Promise.all(
      (key === undefined ? CLI_SETTINGS : CLI_SETTINGS.filter(named(key))).map(settingInfo),
    ),
  }),
  "settings.set": async ({ key, value, approved, expected }) => {
    const setting = CLI_SETTINGS.find(named(key));
    if (!setting) {
      throw new UiRequestError(`no setting "${key}"; nexus settings list shows them`);
    }
    if (!setting.set) {
      throw new UiRequestError(`${setting.key} is the user's to change, in Settings`);
    }
    if (value === null) {
      if (!setting.reset) throw new UiRequestError(`${setting.key} has no default to go back to`);
      await setting.reset();
    } else {
      const parsed = setting.parse ? await setting.parse(value) : parseSettingValue(setting, value);
      if ("error" in parsed) throw new UiRequestError(`${setting.key}: ${parsed.error}`);
      if (parsed.value === true && settingAskingToTurnOn(setting.key) && approved !== true) {
        throw new UiRequestError(
          `${setting.key}: turning it on needs the user's approval, which nexus settings set asks for`,
        );
      }
      if (lspPathSetting(setting.key) && String(parsed.value).trim() !== "" && approved !== true) {
        throw new UiRequestError(
          `${setting.key}: a server path names a program to run and needs the user's approval, which nexus settings set asks for`,
        );
      }
      if (expected !== undefined && (await setting.get()).value !== expected) {
        throw new UiRequestError(
          `${setting.key} changed while waiting for the user's approval; run the command again`,
        );
      }
      await setting.set(parsed.value);
    }
    return { setting: await settingInfo(setting) };
  },
};
