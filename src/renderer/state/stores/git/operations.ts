import type {
  CommitResult,
  GitContinueOpResult,
  GitFastForwardResult,
  GitFetchAllResult,
  GitMarkResolvedResult,
  GitMergeMode,
  GitMergeResult,
  GitRebaseResult,
  GitSyncResult,
  PullResult,
  PushResult,
} from "../../../../shared/git/types";
import { ipcCallResult, unwrapGitResult } from "../../../ipc/client";
import { getCommitDraft, setCommitDraftText } from "./commit-drafts";
import { cancelCommitDraftSave } from "./draft-persistence";
import { createRefOperations } from "./operations-refs";
import { persistPanelState } from "./panel-state-io";
import { resolveCommitOptions } from "./session-defaults";
import type { GitStoreContext } from "./store-context";
import {
  gitStoreErrorFromUnknown,
  isAbortError,
  normalizePushOptions,
  pendingRetryFromPushError,
} from "./store-helpers";
import type { CommitOptions, CreateBranchOptions, GitPushOptions } from "./types";

export interface OperationsSlice {
  stage: (workspaceId: string, relPaths: string[]) => Promise<void>;
  unstage: (workspaceId: string, relPaths: string[]) => Promise<void>;
  stageContent: (
    workspaceId: string,
    relPath: string,
    kind: "stage" | "unstage",
    contentOf: (signal: AbortSignal) => Promise<string | null>,
  ) => Promise<void>;
  discard: (
    workspaceId: string,
    relPaths: string[],
    source?: import("../../../../shared/git/types-operations").GitExpandedGroupKey,
  ) => Promise<void>;
  commit: (workspaceId: string, options?: CommitOptions) => Promise<CommitResult | undefined>;
  commitAmend: (
    workspaceId: string,
    options?: Omit<CommitOptions, "amend">,
  ) => Promise<CommitResult | undefined>;
  commitEmpty: (workspaceId: string, message: string) => Promise<CommitResult | undefined>;
  undoLastCommit: (workspaceId: string) => Promise<void>;
  fetch: (workspaceId: string, remote?: string) => Promise<void>;
  fetchAll: (workspaceId: string) => Promise<GitFetchAllResult | undefined>;
  pull: (workspaceId: string) => Promise<PullResult | undefined>;
  push: (workspaceId: string, options?: GitPushOptions) => Promise<PushResult | undefined>;
  pushTags: (workspaceId: string, remote?: string) => Promise<void>;
  sync: (workspaceId: string) => Promise<GitSyncResult | undefined>;
  stash: (workspaceId: string, message?: string) => Promise<void>;
  stashPop: (workspaceId: string) => Promise<void>;
  stashApply: (workspaceId: string, index: number) => Promise<boolean>;
  stashDrop: (workspaceId: string, index: number) => Promise<boolean>;
  stashGroup: (workspaceId: string, paths: string[], message?: string) => Promise<boolean>;
  checkout: (workspaceId: string, ref: string) => Promise<void>;
  checkoutDetached: (workspaceId: string, sha: string) => Promise<void>;
  checkoutTracking: (workspaceId: string, remoteRef: string) => Promise<void>;
  merge: (
    workspaceId: string,
    branch: string,
    mode?: GitMergeMode,
  ) => Promise<GitMergeResult | undefined>;
  rebase: (workspaceId: string, onto: string) => Promise<GitRebaseResult | undefined>;
  cherryPick: (workspaceId: string, sha: string) => Promise<boolean>;
  abortOp: (workspaceId: string) => Promise<void>;
  continueOp: (workspaceId: string) => Promise<GitContinueOpResult | undefined>;
  markResolved: (
    workspaceId: string,
    paths: string[],
  ) => Promise<GitMarkResolvedResult | undefined>;
  resetSoft: (workspaceId: string, targetSha: string) => Promise<boolean>;
  createBranch: (
    workspaceId: string,
    name: string,
    checkoutOrOptions?: boolean | CreateBranchOptions,
  ) => Promise<void>;
  deleteBranch: (workspaceId: string, name: string, force?: boolean) => Promise<void>;
  deleteRemoteBranch: (workspaceId: string, remote: string, name: string) => Promise<void>;
  renameBranch: (workspaceId: string, from: string, to: string) => Promise<void>;
  setUpstream: (workspaceId: string, branch: string, upstream: string | null) => Promise<void>;
  fastForwardBranch: (
    workspaceId: string,
    branch: string,
    remote: string,
    remoteRef: string,
  ) => Promise<GitFastForwardResult | undefined>;
  addRemote: (workspaceId: string, name: string, url: string) => Promise<boolean>;
  removeRemote: (workspaceId: string, name: string) => Promise<boolean>;
  createTag: (
    workspaceId: string,
    name: string,
    options?: { ref?: string; message?: string },
  ) => Promise<boolean>;
  deleteTag: (workspaceId: string, name: string) => Promise<boolean>;
  deleteRemoteTag: (workspaceId: string, remote: string, name: string) => Promise<boolean>;
  setAutofetchInterval: (
    workspaceId: string,
    intervalMin: import("../../../../shared/git/types-operations").GitAutofetchIntervalMin,
  ) => Promise<void>;
  pauseAutofetch: (workspaceId: string) => Promise<void>;
  resumeAutofetch: (workspaceId: string) => Promise<void>;
  clearPendingNonFFRetry: (workspaceId: string) => void;
}

export function createOperationsSlice(ctx: GitStoreContext): OperationsSlice {
  const {
    get,
    isOperationLive,
    updateExistingSession,
    beginOperation,
    finishOperation,
    runOperation,
    recordEnvelopeError,
  } = ctx;

  function clearCommitDraftAfterCommit(workspaceId: string): void {
    cancelCommitDraftSave(workspaceId);
    setCommitDraftText(workspaceId, "");
    persistPanelState(workspaceId, { commitDraft: "" });
  }

  return {
    async stage(workspaceId, relPaths) {
      if (relPaths.length === 0) return;
      await runOperation(workspaceId, "stage", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "stage", { workspaceId, relPaths }, { signal })),
      );
    },

    async unstage(workspaceId, relPaths) {
      if (relPaths.length === 0) return;
      await runOperation(workspaceId, "unstage", async (signal) =>
        unwrapGitResult(
          await ipcCallResult("git", "unstage", { workspaceId, relPaths }, { signal }),
        ),
      );
    },

    async stageContent(workspaceId, relPath, kind, contentOf) {
      await runOperation(workspaceId, kind, async (signal) => {
        const content = await contentOf(signal);
        if (content === null) return;
        unwrapGitResult(
          await ipcCallResult("git", "stageContent", { workspaceId, relPath, content }, { signal }),
        );
      });
    },

    async discard(workspaceId, relPaths, source) {
      if (relPaths.length === 0) return;
      await runOperation(workspaceId, "discard", async (signal) =>
        unwrapGitResult(
          await ipcCallResult(
            "git",
            "discardChanges",
            { workspaceId, relPaths, source },
            { signal },
          ),
        ),
      );
    },

    async commit(workspaceId, options = {}) {
      const message = options.message ?? getCommitDraft(workspaceId);
      const commitOptions = resolveCommitOptions(workspaceId, options, get().sessions);
      const result = await runOperation(workspaceId, "commit", async (signal) =>
        unwrapGitResult(
          await ipcCallResult(
            "git",
            "commit",
            {
              workspaceId,
              message,
              amend: options.amend,
              sign: commitOptions.sign,
              signoff: commitOptions.signoff,
              noVerify: commitOptions.noVerify,
            },
            { signal },
          ),
        ),
      );

      if (result) {
        clearCommitDraftAfterCommit(workspaceId);
      }

      return result;
    },

    async commitAmend(workspaceId, options = {}) {
      const message = options.message ?? getCommitDraft(workspaceId);
      const commitOptions = resolveCommitOptions(workspaceId, options, get().sessions);
      const inlineMessage = message.trim().length > 0 ? message : undefined;
      const result = await runOperation(workspaceId, "commit", async (signal) =>
        unwrapGitResult(
          await ipcCallResult(
            "git",
            "commitAmend",
            {
              workspaceId,
              message: inlineMessage,
              sign: commitOptions.sign,
              signoff: commitOptions.signoff,
              noVerify: commitOptions.noVerify,
            },
            { signal },
          ),
        ),
      );

      if (result) {
        clearCommitDraftAfterCommit(workspaceId);
      }

      return result;
    },

    async commitEmpty(workspaceId, message) {
      const commitOptions = resolveCommitOptions(workspaceId, {}, get().sessions);
      const result = await runOperation(workspaceId, "commit", async (signal) =>
        unwrapGitResult(
          await ipcCallResult(
            "git",
            "commitEmpty",
            {
              workspaceId,
              message,
              sign: commitOptions.sign,
              signoff: commitOptions.signoff,
              noVerify: commitOptions.noVerify,
            },
            { signal },
          ),
        ),
      );

      if (result) {
        clearCommitDraftAfterCommit(workspaceId);
      }

      return result;
    },

    async undoLastCommit(workspaceId) {
      await runOperation(workspaceId, "undoLastCommit", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "undoLastCommit", { workspaceId }, { signal })),
      );
    },

    async fetch(workspaceId, remote) {
      await runOperation(workspaceId, "fetch", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "fetch", { workspaceId, remote }, { signal })),
      );
    },

    async fetchAll(workspaceId) {
      return runOperation(workspaceId, "fetch", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "fetchAll", { workspaceId }, { signal })),
      );
    },

    async pull(workspaceId) {
      return runOperation(workspaceId, "pull", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "pull", { workspaceId }, { signal })),
      );
    },

    async push(workspaceId, options = {}) {
      const originalPushOpts = normalizePushOptions(options);
      const ctrl = beginOperation(workspaceId, "push");
      try {
        const result = unwrapGitResult(
          await ipcCallResult(
            "git",
            "push",
            { workspaceId, force: originalPushOpts.force, publish: originalPushOpts.publish },
            { signal: ctrl.signal },
          ),
        );
        updateExistingSession(workspaceId, (session) => ({
          ...session,
          pendingNonFFRetry: null,
        }));
        return result;
      } catch (error) {
        if (isOperationLive(workspaceId, ctrl) && !isAbortError(error)) {
          const lastError = gitStoreErrorFromUnknown(error, "push");
          updateExistingSession(workspaceId, (session) => ({
            ...session,
            lastError,
            pendingNonFFRetry: pendingRetryFromPushError(session, lastError, originalPushOpts),
          }));
        }
        return undefined;
      } finally {
        finishOperation(workspaceId, "push", ctrl);
      }
    },

    async pushTags(workspaceId, remote) {
      await runOperation(workspaceId, "pushTags", async (signal) =>
        unwrapGitResult(
          await ipcCallResult("git", "pushTags", { workspaceId, remote }, { signal }),
        ),
      );
    },

    async sync(workspaceId) {
      const result = await runOperation(workspaceId, "sync", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "sync", { workspaceId }, { signal })),
      );
      if (result?.pulled === "error" && result.pullError) {
        recordEnvelopeError(workspaceId, "sync", result.pullError);
      }
      return result;
    },

    async stash(workspaceId, message) {
      await runOperation(workspaceId, "stash", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "stash", { workspaceId, message }, { signal })),
      );
    },

    async stashPop(workspaceId) {
      await runOperation(workspaceId, "stashPop", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "stashPop", { workspaceId }, { signal })),
      );
    },

    async stashApply(workspaceId, index) {
      const result = await runOperation(workspaceId, "stashApply", async (signal) => {
        unwrapGitResult(
          await ipcCallResult("git", "stashApply", { workspaceId, index }, { signal }),
        );
        return true;
      });
      return result === true;
    },

    async stashDrop(workspaceId, index) {
      const result = await runOperation(workspaceId, "stashDrop", async (signal) => {
        unwrapGitResult(
          await ipcCallResult("git", "stashDrop", { workspaceId, index }, { signal }),
        );
        return true;
      });
      return result === true;
    },

    async stashGroup(workspaceId, paths, message) {
      if (paths.length === 0) return false;
      const result = await runOperation(workspaceId, "stashGroup", async (signal) => {
        unwrapGitResult(
          await ipcCallResult("git", "stashGroup", { workspaceId, paths, message }, { signal }),
        );
        return true;
      });
      return result === true;
    },

    ...createRefOperations(ctx),
  };
}
