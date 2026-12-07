import { ipcCallResult, unwrapIpcResult } from "@/ipc/client";
import { useAgentCliStore } from "@/state/stores/agent-cli";
import { useAgentListViewStore } from "@/state/stores/agent-list-view";
import { useLspSettingsStore } from "@/state/stores/lsp-settings";
import { useNoteSummarySettings } from "@/state/stores/note-summary";
import { useNotificationsStore } from "@/state/stores/notifications";
import { useUpdatesStore } from "@/state/stores/updates";
import { useVoiceStore, type VoiceLanguagePreference } from "@/state/stores/voice";
import { AGENT_LIST_VIEWS, DEFAULT_AGENT_LIST_VIEW } from "../../../shared/agent-list/view";
import { LSP_PATH_SHAPE } from "../../../shared/cli/settings";
import { BUILTIN_LSP_PRESETS } from "../../../shared/lsp/config";
import {
  isLspLanguageChosen,
  isLspLowMemory,
  LSP_MAX_ACTIVE_WORKSPACES_LIMIT,
  LSP_PATH_LANGUAGES,
} from "../../../shared/lsp/settings";
import { MAX_VOICE_TERM_CHARS, MAX_VOICE_TERMS } from "../../../shared/remote/voice";
import { LSP_MAX_ACTIVE_WORKSPACES } from "../../../shared/util/timing-constants";
import { addTerms, splitTerms } from "../voice/terms";
import { UiRequestError } from "./handler";
import {
  type CliSetting,
  changeLspSettings,
  currentSummaryModels,
  currentSummaryProfile,
  DEFAULT_SUMMARY_MODEL,
  remoteReading,
  save,
  saveSummary,
  saveVoiceTerms,
  setLspLanguage,
  setLspMaxActiveWorkspaces,
  setVoiceLanguage,
  summaryModelNamed,
  summaryProfileNamed,
  voiceMemorySetting,
  voiceTerms,
} from "./settings-support";

export const SERVICE_SETTINGS: readonly CliSetting[] = [
  {
    key: "sessions.defaultView",
    summary: "The view an agent list opens in",
    type: "choice",
    choices: AGENT_LIST_VIEWS,
    get: () => {
      const value = useAgentListViewStore.getState().defaultView;
      return { value: value ?? DEFAULT_AGENT_LIST_VIEW, changed: value !== undefined };
    },
    set: (value) =>
      useAgentListViewStore.getState().setDefault(value as (typeof AGENT_LIST_VIEWS)[number]),
    reset: () => useAgentListViewStore.getState().setDefault(undefined),
  },
  {
    key: "notifications.desktop",
    summary: "Whether agents' notifications show on the desktop",
    type: "boolean",
    get: () => {
      const value = useNotificationsStore.getState().osEnabled;
      return { value, changed: !value };
    },
    set: (value) => {
      useNotificationsStore.getState().setOsEnabled(value as boolean);
      save({ osNotificationsEnabled: value as boolean });
    },
    reset: () => {
      useNotificationsStore.getState().setOsEnabled(true);
      save({ osNotificationsEnabled: true });
    },
  },
  {
    key: "notifications.rateLimitWarning",
    summary: "Whether Claude tabs warn when the usage limit is near",
    type: "boolean",
    get: () => {
      const value = useNotificationsStore.getState().rateLimitWarnings;
      return { value, changed: !value };
    },
    set: (value) => {
      useNotificationsStore.getState().setRateLimitWarnings(value as boolean);
      save({ rateLimitWarnings: value as boolean });
    },
    reset: () => {
      useNotificationsStore.getState().setRateLimitWarnings(true);
      save({ rateLimitWarnings: true });
    },
  },
  {
    key: "lsp.enabled",
    summary: "Whether language servers are enabled",
    type: "boolean",
    get: () => {
      const { enabled } = useLspSettingsStore.getState().settings;
      return { value: enabled, changed: enabled };
    },
    set: async (value) => {
      const enabled = value as boolean;
      unwrapIpcResult(await ipcCallResult("lsp", "setEnabled", { enabled }));
      changeLspSettings((settings) => ({ ...settings, enabled }));
    },
    reset: async () => {
      unwrapIpcResult(await ipcCallResult("lsp", "setEnabled", { enabled: false }));
      changeLspSettings((settings) => ({ ...settings, enabled: false }));
    },
  },
  {
    key: "lsp.maxActiveWorkspaces",
    summary: "Maximum number of workspaces with active language servers",
    type: "integer",
    min: 1,
    max: LSP_MAX_ACTIVE_WORKSPACES_LIMIT,
    get: () => {
      const { maxActiveWorkspaces } = useLspSettingsStore.getState().settings;
      return {
        value: maxActiveWorkspaces,
        changed: maxActiveWorkspaces !== LSP_MAX_ACTIVE_WORKSPACES,
      };
    },
    set: (value) => setLspMaxActiveWorkspaces(value as number),
    reset: () => setLspMaxActiveWorkspaces(LSP_MAX_ACTIVE_WORKSPACES),
  },
  ...BUILTIN_LSP_PRESETS.map((preset): CliSetting => {
    const { languageId } = preset;
    const system = "system" in preset && preset.system === true;
    return {
      key: `lsp.${languageId}`,
      summary: system
        ? `Whether the ${languageId} language server you installed runs`
        : `Whether the bundled ${languageId} language server runs`,
      type: "boolean",
      get: () => {
        const settings = useLspSettingsStore.getState().settings.languages[languageId];
        const value = isLspLanguageChosen(languageId, settings);
        return { value, changed: value === system };
      },
      set: (value) => setLspLanguage(languageId, { enabled: value as boolean }),
      reset: () => setLspLanguage(languageId, { enabled: !system }),
    };
  }),
  {
    key: "lsp.typescript.lowMemory",
    summary: "Whether the TypeScript language server saves memory, skipping its syntax server",
    type: "boolean",
    get: () => {
      const settings = useLspSettingsStore.getState().settings.languages.typescript;
      return { value: isLspLowMemory(settings), changed: settings?.lowMemory === false };
    },
    set: (value) => setLspLanguage("typescript", { lowMemory: value as boolean }),
    reset: () => setLspLanguage("typescript", { lowMemory: true }),
  },
  ...LSP_PATH_LANGUAGES.map(
    (languageId): CliSetting => ({
      key: `lsp.${languageId}.path`,
      summary: `The ${languageId} language server you installed: its path, or "" to look on the PATH; setting a path asks the user`,
      ...LSP_PATH_SHAPE,
      get: () => {
        const settings = useLspSettingsStore.getState().settings.languages[languageId];
        const value = settings?.path?.trim() ?? "";
        return { value, changed: value !== "" };
      },
      set: (value) => setLspLanguage(languageId, { path: String(value).trim() }),
      reset: () => setLspLanguage(languageId, { path: "" }),
    }),
  ),
  {
    key: "updates.status",
    summary: "The status of the latest update check or download",
    type: "text",
    get: () => {
      const { status } = useUpdatesStore.getState();
      const version =
        status &&
        ("version" in status ? status.version : "latest" in status ? status.latest : undefined);
      return {
        value: status ? [status.kind, version].filter(Boolean).join(" ") : "unchecked",
        changed: false,
      };
    },
  },
  {
    key: "updates.autoCheck",
    summary: "Whether the app looks for updates by itself",
    type: "boolean",
    get: () => {
      const value = useUpdatesStore.getState().autoCheckEnabled;
      return { value, changed: !value };
    },
    set: (value) => {
      useUpdatesStore.getState().setAutoCheckEnabled(value as boolean);
      save({ autoCheckForUpdates: value as boolean });
    },
    reset: () => {
      useUpdatesStore.getState().setAutoCheckEnabled(true);
      save({ autoCheckForUpdates: true });
    },
  },
  {
    key: "agentCli.agentContext",
    summary: "Whether Claude Code sessions are told about nexus when they start",
    type: "boolean",
    get: () => {
      const value = useAgentCliStore.getState().agentContext;
      return { value, changed: !value };
    },
    set: (value) => {
      useAgentCliStore.getState().set({ agentContext: value as boolean });
      save({ cliAgentContext: value as boolean });
    },
    reset: () => {
      useAgentCliStore.getState().set({ agentContext: true });
      save({ cliAgentContext: true });
    },
  },
  {
    key: "voice.terms",
    summary:
      "Words voice input should recognize, for all your computers: the whole list, comma-separated",
    type: "text",
    get: async () => {
      const read = await voiceTerms();
      if ("unavailable" in read) return { value: "", changed: false, ...read };
      return { value: read.terms.join(", "), changed: read.terms.length > 0 };
    },
    parse: async (input) => {
      const read = addTerms([], input);
      if (read.status === "too-long") {
        return { error: `a term is longer than ${MAX_VOICE_TERM_CHARS} characters` };
      }
      if (read.status === "too-many") return { error: `more than ${MAX_VOICE_TERMS} terms` };
      return { value: read.status === "ok" ? read.terms.join(", ") : "" };
    },
    set: (value) => saveVoiceTerms(splitTerms(String(value))),
    reset: () => saveVoiceTerms([]),
  },
  {
    key: "voice.language",
    summary: "What voice input listens for: the app's language, or many languages",
    type: "choice",
    choices: ["app", "multi"],
    get: () => {
      const value = useVoiceStore.getState().language;
      return { value, changed: value !== "app" };
    },
    set: (value) => setVoiceLanguage(value as VoiceLanguagePreference),
    reset: () => setVoiceLanguage("app"),
  },
  remoteReading(
    "remote.control",
    "Whether your other computers and phone may control this one's chats",
    "allowControl",
    false,
  ),
  remoteReading(
    "remote.terminal",
    "Whether your other computers and phone may type into this one's terminals",
    "allowTerminal",
    false,
  ),
  remoteReading(
    "remote.agents",
    "Whether agents on your other computers may act here: ask, allow or deny",
    "agentsPolicy",
    "ask",
    ["ask", "allow", "deny"],
  ),
  remoteReading(
    "remote.phonePush",
    "When your phone is notified: away, always or off",
    "phonePushPolicy",
    "away",
    ["away", "always", "off"],
  ),
  {
    key: "notes.summary",
    summary: "Whether finished recordings are summarized by Claude; turning it on asks the user",
    type: "boolean",
    get: () => {
      const { enabled } = useNoteSummarySettings.getState();
      return { value: enabled, changed: enabled };
    },
    set: (value) =>
      saveSummary({ ...useNoteSummarySettings.getState(), enabled: value as boolean }),
    reset: () => saveSummary({ ...useNoteSummarySettings.getState(), enabled: false }),
  },
  {
    key: "notes.summaryProfile",
    summary:
      "The Claude profile that summarizes recordings: an id or name nexus chat profiles lists",
    type: "choice",
    get: () => {
      const { profiles, profileId, defaultId } = currentSummaryProfile();
      return {
        value: profileId,
        changed: profileId !== defaultId,
        choices: profiles.map(({ id }) => id),
      };
    },
    parse: async (input) => summaryProfileNamed(input),
    set: (value) => {
      const { defaultId, profileId } = currentSummaryProfile();
      if (useNoteSummarySettings.getState().enabled && value !== profileId) {
        throw new UiRequestError(
          "notes.summaryProfile: turn notes.summary off before choosing another profile; turning it back on asks the user",
        );
      }
      const current = useNoteSummarySettings.getState();
      return saveSummary({
        ...current,
        profileId: value === defaultId ? undefined : String(value),
        model: value === profileId ? current.model : undefined,
      });
    },
    reset: () => {
      const { defaultId, profileId } = currentSummaryProfile();
      if (useNoteSummarySettings.getState().enabled && profileId !== defaultId) {
        throw new UiRequestError(
          "notes.summaryProfile: turn notes.summary off before choosing another profile; turning it back on asks the user",
        );
      }
      const current = useNoteSummarySettings.getState();
      return saveSummary({
        ...current,
        profileId: undefined,
        model: profileId === defaultId ? current.model : undefined,
      });
    },
  },
  {
    key: "notes.summaryModel",
    summary: 'The model that summarizes recordings: one its profile has, or "default"',
    type: "choice",
    get: () => {
      const { model } = useNoteSummarySettings.getState();
      return {
        value: model ?? DEFAULT_SUMMARY_MODEL,
        changed: model !== undefined,
        choices: [DEFAULT_SUMMARY_MODEL, ...currentSummaryModels().choices.map((c) => c.value)],
      };
    },
    parse: async (input) => summaryModelNamed(input),
    set: (value) =>
      saveSummary({
        ...useNoteSummarySettings.getState(),
        model: value === DEFAULT_SUMMARY_MODEL ? undefined : String(value),
      }),
    reset: () => saveSummary({ ...useNoteSummarySettings.getState(), model: undefined }),
  },
  voiceMemorySetting(
    "notes.voiceSuggest",
    "Whether remembered voices suggest names in recordings; turning it on asks the user",
    "suggest",
  ),
  voiceMemorySetting(
    "notes.voiceExpire",
    "Whether a voice not heard in a recording for a year is forgotten; turning it on asks the user",
    "expire",
  ),
  {
    key: "agentCli.crossWorkspace",
    summary: "Whether nexus may change other workspaces than its terminal's: ask, allow or deny",
    type: "choice",
    choices: ["ask", "allow", "deny"],
    get: () => {
      const value = useAgentCliStore.getState().crossWorkspace;
      return { value, changed: value !== "ask" };
    },
  },
  {
    key: "agentCli.enabled",
    summary: "Whether the nexus command works in the app's terminals",
    type: "boolean",
    get: () => {
      const value = useAgentCliStore.getState().enabled;
      return { value, changed: !value };
    },
  },
];
