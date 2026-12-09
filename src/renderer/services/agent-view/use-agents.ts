import { useEffect } from "react";
import { useChangedState } from "../../hooks/use-changed-state";
import { useAgentViewStore } from "../../state/stores/agent-view";
import { useAppFocusStore } from "../../state/stores/app-focus";
import { useClaudeStatusStore } from "../../state/stores/claude-status";
import { useSessionSeenStore } from "../../state/stores/session-seen";
import { useTabActivityStore } from "../../state/stores/tab-activity";
import { useTabsStore } from "../../state/stores/tabs";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import { sessionsInputNow } from "../agent-sessions/use-inbox";
import { useChatStore } from "../chat/store";
import { type Agents, buildAgents, sameAgents } from "./agents";

export function useAgents(enabled = true): Agents {
  const [agents, setAgents] = useChangedState(
    () => buildAgents(sessionsInputNow(useTabActivityStore.getState().activity)),
    sameAgents,
  );
  useEffect(() => {
    if (!enabled) return;
    const update = (): void => {
      const input = sessionsInputNow(useTabActivityStore.getState().activity);
      setAgents((prev) => buildAgents(input, prev));
    };
    const stops = [
      useWorkspacesStore.subscribe(update),
      useTabsStore.subscribe(update),
      useClaudeStatusStore.subscribe(update),
      useSessionSeenStore.subscribe(update),
      useChatStore.subscribe(update),
      useTabActivityStore.subscribe(update),
      useAgentViewStore.subscribe(update),
      useAppFocusStore.subscribe(update),
    ];
    update();
    return () => {
      for (const stop of stops) stop();
    };
  }, [enabled, setAgents]);
  return agents;
}
