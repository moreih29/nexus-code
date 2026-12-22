import type { ChatPanel, ChatPanelPatch } from "./view.js";

export const PANEL_ENDED_WORK = 5;
export const DEFAULT_WORK_ITEMS = 50;

export function patchPanel(panel: ChatPanel, patch: ChatPanelPatch): ChatPanel {
  const next: Record<string, unknown> = { ...panel };
  for (const [key, value] of Object.entries(patch.set)) {
    if (value !== undefined) next[key] = value;
  }
  for (const key of patch.gone ?? []) delete next[key];
  return next as ChatPanel;
}
