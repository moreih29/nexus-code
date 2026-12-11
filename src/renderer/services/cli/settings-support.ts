import { ipcCallResult, unwrapIpcResult } from "@/ipc/client";
import { borrowedClaudeModels, useClaudeModelCatalog } from "@/services/chat/claude/model-catalog";
import { summaryCatalogKey, summaryModels, summaryProfile } from "@/services/notes/summary-models";
import { loadVoiceMemory, voiceMemoryApi } from "@/services/notes/voice-memory";
import { useAgentProfilesStore } from "@/state/stores/agent-profiles";
import { useLspSettingsStore } from "@/state/stores/lsp-settings";
import { useNoteSummarySettings } from "@/state/stores/note-summary";
import { useNotificationsStore } from "@/state/stores/notifications";
import { useVoiceStore, type VoiceLanguagePreference } from "@/state/stores/voice";
import {
  LIMIT_RESUME_BOUNDS,
  LIMIT_RESUME_DEFAULTS,
} from "../../../shared/chat/limit-resume-settings";
import type { CliSettingShape } from "../../../shared/cli/settings";
import type { CliSettingValue } from "../../../shared/cli/ui";
import type { BuiltinLspPresetLanguageId } from "../../../shared/lsp/config";
import type { LspLanguageSettings, LspSettings } from "../../../shared/lsp/settings";
import type { RecordingSummarySettings } from "../../../shared/notes/summary";
import type { ShellChoice } from "../../../shared/pty/shell";
import type { AppState } from "../../../shared/types/app-state";
import { loadShellMenu, shellNamed } from "../terminal/installed-shells";
import { UiRequestError } from "./handler";

export interface CliSettingNow {
  value: CliSettingValue;
  changed: boolean;
  choices?: readonly string[];
  unavailable?: string;
}

export interface CliSetting extends CliSettingShape {
  readonly key: string;
  readonly summary: string;
  get(): CliSettingNow | Promise<CliSettingNow>;
  set?(value: CliSettingValue): void | Promise<void>;
  reset?(): void | Promise<void>;
  parse?(input: string): Promise<{ value: CliSettingValue } | { error: string }>;
}

export function save(patch: Partial<AppState>): void {
  void ipcCallResult("appState", "set", patch);
}

export function limitResumeNumber(
  key: string,
  field: keyof typeof LIMIT_RESUME_BOUNDS,
  summary: string,
): CliSetting {
  const defaultValue = LIMIT_RESUME_DEFAULTS[field];
  return {
    key,
    summary,
    type: "integer",
    ...LIMIT_RESUME_BOUNDS[field],
    get: () => {
      const value = useNotificationsStore.getState().limitResumeOptions[field];
      return { value, changed: value !== defaultValue };
    },
    set: (value) =>
      useNotificationsStore.getState().setLimitResumeOptions({ [field]: value as number }),
    reset: () => useNotificationsStore.getState().setLimitResumeOptions({ [field]: defaultValue }),
  };
}

export const FONT_SIZE = { min: 8, max: 32 } as const;
export const FONT_FAMILY = {
  maxLength: 120,
  pattern: {
    test: /^[A-Za-z0-9\s,'"]*$/,
    says: "a font family is letters, digits, spaces, commas and quotes",
  },
} as const;
export const EDITOR_FONT_SIZE = 16;
export const TERMINAL_FONT_SIZE = 14;
export const LINE_HEIGHTS = ["1.0", "1.2", "1.4"] as const;
export const EDITOR_LINE_HEIGHT = 1.4;

export function family(value: CliSettingValue): string | undefined {
  const text = String(value).trim();
  return text === "" ? undefined : text;
}

export const OPEN_IN = ["source", "preview"] as const;

export const SYSTEM_SHELL = "system";

export async function shellNamedNow(name: string): Promise<ShellChoice | undefined | null> {
  if (name.trim().toLowerCase() === SYSTEM_SHELL) return undefined;
  const { entries } = await loadShellMenu();
  return shellNamed(entries, name)?.choice ?? null;
}

const VOICE_TERMS_MS = 5_000;

function voiceTermsFailure(kind: string | undefined): string {
  return kind === "session-expired"
    ? "not signed in to NexusCode (Settings › Remote)"
    : "the NexusCode server did not answer";
}

export async function voiceTerms(): Promise<{ terms: string[] } | { unavailable: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ unavailable: string }>((resolve) => {
    timer = setTimeout(
      () => resolve({ unavailable: voiceTermsFailure(undefined) }),
      VOICE_TERMS_MS,
    );
  });
  const asked = ipcCallResult("remote", "voiceTerms", undefined).then(
    (result) =>
      result.ok ? { terms: result.value.terms } : { unavailable: voiceTermsFailure(result.kind) },
    () => ({ unavailable: voiceTermsFailure(undefined) }),
  );
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

export async function saveVoiceTerms(terms: string[]): Promise<void> {
  const result = await ipcCallResult("remote", "setVoiceTerms", { terms });
  if (!result.ok) throw new UiRequestError(`voice.terms: ${voiceTermsFailure(result.kind)}`);
}

export function changeLspSettings(change: (settings: LspSettings) => LspSettings): void {
  const store = useLspSettingsStore.getState();
  store.hydrate(change(store.settings));
}

export async function setLspMaxActiveWorkspaces(count: number): Promise<void> {
  unwrapIpcResult(await ipcCallResult("lsp", "setMaxActiveWorkspaces", { count }));
  changeLspSettings((settings) => ({ ...settings, maxActiveWorkspaces: count }));
}

export async function setLspLanguage(
  languageId: BuiltinLspPresetLanguageId,
  patch: LspLanguageSettings,
): Promise<void> {
  unwrapIpcResult(
    await ipcCallResult("lsp", "setLanguageSettings", { languageId, settings: patch }),
  );
  changeLspSettings((settings) => ({
    ...settings,
    languages: {
      ...settings.languages,
      [languageId]: { ...settings.languages[languageId], ...patch },
    },
  }));
}

export function setVoiceLanguage(language: VoiceLanguagePreference): void {
  useVoiceStore.getState().setLanguage(language);
  save({ voiceLanguage: language });
}

export function remoteReading(
  key: string,
  summary: string,
  method: "allowControl" | "allowTerminal" | "agentsPolicy" | "phonePushPolicy",
  defaultValue: CliSettingValue,
  choices?: readonly string[],
): CliSetting {
  return {
    key,
    summary,
    type: choices ? "choice" : "boolean",
    ...(choices ? { choices } : {}),
    get: async () => {
      const result = await ipcCallResult("remote", method, undefined);
      if (!result.ok) return { value: defaultValue, changed: false, unavailable: result.message };
      return { value: result.value, changed: result.value !== defaultValue };
    },
  };
}

export async function saveSummary(next: RecordingSummarySettings): Promise<void> {
  unwrapIpcResult(await ipcCallResult("appState", "set", { noteSummary: next }));
  useNoteSummarySettings.setState(next, true);
}

export function currentSummaryProfile() {
  return summaryProfile(useAgentProfilesStore.getState().config, useNoteSummarySettings.getState());
}

export function currentSummaryModels() {
  const { profileId, profile } = currentSummaryProfile();
  const discovered = borrowedClaudeModels(
    useClaudeModelCatalog.getState(),
    summaryCatalogKey(profileId, profile),
    "",
  );
  return { profile, ...summaryModels(profile, discovered) };
}

export const DEFAULT_SUMMARY_MODEL = "default";

export function summaryProfileNamed(input: string): { value: CliSettingValue } | { error: string } {
  const { profiles } = currentSummaryProfile();
  const exact = profiles.find(({ id }) => id === input);
  if (exact) return { value: exact.id };
  const wanted = input.trim().toLowerCase();
  const found = profiles.filter(
    ({ id, name }) => id.toLowerCase() === wanted || name.trim().toLowerCase() === wanted,
  );
  if (found.length > 1) return { error: `more than one Claude profile is "${input}"; give its id` };
  const [profile] = found;
  if (!profile)
    return { error: `no Claude profile "${input}"; nexus chat profiles --agent claude lists them` };
  return { value: profile.id };
}

export function summaryModelNamed(input: string): { value: CliSettingValue } | { error: string } {
  const { profile, choices } = currentSummaryModels();
  const text = input.trim();
  if (text.toLowerCase() === DEFAULT_SUMMARY_MODEL) return { value: DEFAULT_SUMMARY_MODEL };
  if (!profile) return { error: "its profile is gone; choose another with notes.summaryProfile" };
  const found =
    choices.find(({ value }) => value === text) ??
    choices.find(({ value }) => value.toLowerCase() === text.toLowerCase());
  if (found) return { value: found.value };
  return {
    error: `"${input}" is not a model of that profile: ${[DEFAULT_SUMMARY_MODEL, ...choices.map((c) => c.value)].join(", ")}`,
  };
}

export function voiceMemorySetting(
  key: string,
  summary: string,
  field: "suggest" | "expire",
): CliSetting {
  return {
    key,
    summary,
    type: "boolean",
    get: async () => {
      const status = await loadVoiceMemory();
      if (!status)
        return { value: true, changed: false, unavailable: "voice memory did not answer" };
      if (!status.available)
        return {
          value: status[field],
          changed: false,
          unavailable: "remembering voices is not available on this computer",
        };
      return { value: status[field], changed: !status[field] };
    },
    set: async (value) => {
      try {
        await voiceMemoryApi.configure({ [field]: value as boolean });
      } catch {
        throw new UiRequestError(
          `${key}: remembered voices could not be changed; their keychain may be locked`,
        );
      }
    },
  };
}
