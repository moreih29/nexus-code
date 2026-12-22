import type { AgentItemsChange } from "./rpc-content.js";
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

export function patchAgentItems<T>(
  items: readonly T[] | undefined,
  change: Omit<AgentItemsChange, "items"> & { items: readonly { index: number; item: T }[] },
): T[] | null {
  const next = (items ?? []).slice(0, change.total);
  for (const { index, item } of change.items) {
    if (index > next.length) return null;
    next[index] = item;
  }
  return next.length === change.total ? next : null;
}

export function patchTerminalText(
  text: string,
  change: { start: number; text: string; dropped?: number },
): string {
  const kept = change.dropped ? text.slice(change.dropped) : text;
  return kept.slice(0, change.start) + change.text;
}
