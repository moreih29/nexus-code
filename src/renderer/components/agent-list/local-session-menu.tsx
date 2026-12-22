import { createContext, type ReactElement, type ReactNode, useContext } from "react";
import type { AgentSession } from "../../services/agent-sessions/model";
import { renameSessionTab } from "../../services/chat/rename-tab";
import { closeTabWithConfirm } from "../../services/editor/save/close-tab";
import { SessionMenu, useSessionRename } from "./session-menu";

const StartRename = createContext<((session: AgentSession) => void) | null>(null);

async function rename(session: AgentSession, title: string): Promise<void> {
  renameSessionTab(session.workspaceId, session.tabId, title);
}

export function LocalSessionMenus({ children }: { children: ReactNode }) {
  const { start, dialog } = useSessionRename(rename);
  return (
    <StartRename.Provider value={start}>
      {children}
      {dialog}
    </StartRename.Provider>
  );
}

export function LocalSessionMenu({
  session,
  children,
}: {
  session: AgentSession;
  children: ReactElement;
}) {
  const start = useContext(StartRename);
  if (!start) return children;
  return (
    <SessionMenu
      onRename={() => start(session)}
      onClose={() => void closeTabWithConfirm(session.workspaceId, session.tabId)}
    >
      {children}
    </SessionMenu>
  );
}
