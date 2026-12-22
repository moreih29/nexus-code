import { useCallback } from "react";
import { type ChatTabState, type RevealPart, takeReveal } from "../../services/chat/store";
import type { RemotePanelAsk, RemotePanelPart } from "./session-side-panel";

const PANEL_PARTS: ReadonlySet<string> = new Set<RemotePanelPart>([
  "status",
  "context",
  "usage",
  "jobs",
  "changes",
  "mcp",
]);

export function isPanelPart(part: RevealPart): part is RemotePanelPart {
  return PANEL_PARTS.has(part);
}

export function usePanelAsk(key: string, { reveal }: Pick<ChatTabState, "reveal">) {
  const onRevealed = useCallback((seq: number) => takeReveal(key, seq), [key]);
  const ask: RemotePanelAsk | null =
    reveal && isPanelPart(reveal.part) ? { ...reveal, part: reveal.part } : null;
  return { reveal: ask, onRevealed };
}
