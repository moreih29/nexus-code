import { create } from "zustand";
import { createLogger } from "../../../shared/log/renderer";
import {
  type AppState,
  MOVED_CONVERSATIONS_MAX,
  type MovedConversation,
} from "../../../shared/types/app-state";
import { ipcCallResult } from "../../ipc/client";

const log = createLogger("moved-conversations");

interface MovedConversationsState {
  moves: readonly MovedConversation[];
  hydrate(state: Partial<Pick<AppState, "movedConversations">>): void;
  add(move: MovedConversation): void;
}

export const useMovedConversationsStore = create<MovedConversationsState>((set, get) => ({
  moves: [],

  hydrate(state) {
    set({ moves: state.movedConversations ?? [] });
  },

  add(move) {
    const kept = get().moves.filter((m) => m.from !== move.from || m.to !== move.to);
    const moves = [...kept, move].slice(-MOVED_CONVERSATIONS_MAX);
    set({ moves });
    void ipcCallResult("appState", "set", { movedConversations: moves }).then((result) => {
      if (!result.ok) log.warn(`appState set (moved conversations) failed: ${result.message}`);
    });
  },
}));
