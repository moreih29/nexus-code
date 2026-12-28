import { create } from "zustand";
import type { RemoteInboxItem } from "../../services/agent-sessions/inbox";
import type { RemoteResults } from "../../services/agent-view/remote-results";

interface RemoteInboxState {
  items: readonly RemoteInboxItem[];
  results: Pick<RemoteResults, "markSeen"> | null;
}

export const useRemoteInboxStore = create<RemoteInboxState>(() => ({ items: [], results: null }));
