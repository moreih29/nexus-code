import { rec } from "../values";

export type CodexCollaborationMode = "plan" | "default";

export interface CodexCollaborationSettings {
  reasoning_effort: string | null;
  developer_instructions: string | null;
}

export function collaborationModeOf(value: unknown): CodexCollaborationMode | undefined {
  return value === "plan" || value === "default" ? value : undefined;
}

export function collaborationPresetsOf(raw: unknown) {
  const presets: Partial<Record<CodexCollaborationMode, { effort?: string }>> = {};
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const preset = rec(entry);
      const mode = collaborationModeOf(preset?.mode);
      if (mode) {
        const effort = preset?.reasoning_effort;
        presets[mode] = typeof effort === "string" ? { effort } : {};
      }
    }
  }
  return presets;
}

export function collaborationSettingsOf(raw: unknown) {
  const value = rec(raw);
  const mode = collaborationModeOf(value?.mode);
  const settings = rec(value?.settings);
  if (!mode || !settings) return undefined;
  const { reasoning_effort, developer_instructions } = settings;
  return {
    mode,
    settings: {
      reasoning_effort: typeof reasoning_effort === "string" ? reasoning_effort : null,
      developer_instructions:
        typeof developer_instructions === "string" ? developer_instructions : null,
    },
  };
}
