import { create } from "zustand";
import type { RelaySender } from "../../../shared/chat/relay";
import { createLogger } from "../../../shared/log/renderer";
import {
  type AppState,
  CODEX_COMMAND_TEXT_MAX,
  CODEX_COMMANDS_MAX,
  type CodexCommand,
} from "../../../shared/types/app-state";
import { ipcCallResult } from "../../ipc/client";

const log = createLogger("codex-commands");

interface CodexCommandsState {
  commands: readonly CodexCommand[];
  hydrate(state: Partial<Pick<AppState, "codexCommands">>): void;
  add(commands: readonly CodexCommand[]): void;
  setSender(threadId: string, at: number, from: RelaySender): void;
  copy(from: string, to: string, kept: (command: CodexCommand) => boolean): void;
  forget(threadId: string): void;
}

export const useCodexCommandsStore = create<CodexCommandsState>((set, get) => {
  const save = (commands: readonly CodexCommand[]) => {
    const kept = commands.slice(-CODEX_COMMANDS_MAX);
    set({ commands: kept });
    void ipcCallResult("appState", "set", { codexCommands: kept }).then((result) => {
      if (!result.ok) log.warn(`appState set (Codex commands) failed: ${result.message}`);
    });
  };
  return {
    commands: [],

    hydrate(state) {
      set({ commands: state.codexCommands ?? [] });
    },

    add(commands) {
      if (commands.length === 0) return;
      const cut = commands.map((c) => ({ ...c, text: c.text.slice(0, CODEX_COMMAND_TEXT_MAX) }));
      save([...get().commands, ...cut]);
    },

    setSender(threadId, at, from) {
      const { waits: _waits, ...sender } = from;
      const isIt = (c: CodexCommand) => c.threadId === threadId && c.at === at;
      if (!get().commands.some(isIt)) return;
      save(get().commands.map((c) => (isIt(c) ? { ...c, from: sender } : c)));
    },

    copy(from, to, kept) {
      const copies = get().commands.filter((c) => c.threadId === from && kept(c));
      if (copies.length > 0)
        save([...get().commands, ...copies.map((c) => ({ ...c, threadId: to }))]);
    },

    forget(threadId) {
      const left = get().commands.filter((c) => c.threadId !== threadId);
      if (left.length < get().commands.length) save(left);
    },
  };
});
