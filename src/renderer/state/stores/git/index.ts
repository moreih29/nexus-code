import { create } from "zustand";
import { registerWorkspaceCleanup } from "../../workspace-cleanup";
import { installCommitDraftFlushListeners } from "./draft-persistence";
import { installGitEventSubscriptions } from "./event-subscriptions";
import { createOperationsSlice, type OperationsSlice } from "./operations";
import { createPanelUiSlice, type PanelUiSlice } from "./panel-ui";
import { createQueriesSlice, type QueriesSlice } from "./queries";
import { createSessionLifecycleSlice, type SessionLifecycleSlice } from "./session-lifecycle";
import { createGitStoreContext } from "./store-context";
import type {
  CommitOptions,
  CreateBranchOptions,
  GitInFlightOp,
  GitOperationKind,
  GitPushOptions,
  GitSession,
  GitStoreError,
  PendingNonFFRetry,
} from "./types";

export type {
  CommitOptions,
  CreateBranchOptions,
  GitInFlightOp,
  GitOperationKind,
  GitPushOptions,
  GitSession,
  GitStoreError,
  PendingNonFFRetry,
};

type GitState = { sessions: Map<string, GitSession> } & SessionLifecycleSlice &
  OperationsSlice &
  QueriesSlice &
  PanelUiSlice;

export const useGitStore = create<GitState>((set, get) => {
  registerWorkspaceCleanup((id) => {
    get().closeAllForWorkspace(id);
  });

  // biome-ignore lint/suspicious/noExplicitAny: zustand set/get are typed by the create<GitState> wrapper
  const ctx = createGitStoreContext(set as (updater: (state: any) => any) => void, get);

  return {
    sessions: new Map(),
    ...createSessionLifecycleSlice(ctx),
    ...createOperationsSlice(ctx),
    ...createQueriesSlice(ctx),
    ...createPanelUiSlice(ctx),
  };
});

installGitEventSubscriptions();
installCommitDraftFlushListeners();

export function useGitSession(workspaceId: string): GitSession | undefined {
  return useGitStore((s) => s.sessions.get(workspaceId));
}
