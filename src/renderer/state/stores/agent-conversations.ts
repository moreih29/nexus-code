import { create } from "zustand";
import { createLogger } from "../../../shared/log/renderer";
import { AGENT_CONVERSATIONS_MAX, type AppState } from "../../../shared/types/app-state";
import { ipcCallResult } from "../../ipc/client";

const log = createLogger("agent-conversations");

interface AgentConversationsState {
  ids: readonly string[];
  hydrate(state: Partial<Pick<AppState, "agentConversations">>): void;
  add(id: string): void;
}

export const useAgentConversationsStore = create<AgentConversationsState>((set, get) => ({
  ids: [],

  hydrate(state) {
    set({ ids: state.agentConversations ?? [] });
  },

  add(id) {
    if (get().ids.includes(id)) return;
    const ids = [...get().ids, id].slice(-AGENT_CONVERSATIONS_MAX);
    set({ ids });
    void ipcCallResult("appState", "set", { agentConversations: ids }).then((result) => {
      if (!result.ok) log.warn(`appState set (agent conversations) failed: ${result.message}`);
    });
  },
}));
