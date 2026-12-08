import type {
  CommitResult,
  GitCherryPickResult,
  GitContinueOpResult,
  GitFastForwardResult,
  GitMarkResolvedResult,
  GitMergeMode,
  GitMergeResult,
  GitRebaseResult,
  GitStatus,
} from "../../../../shared/git/types";
import type {
  GitBranchCreateOptions,
  GitBranchDeleteOptions,
  GitBranchDeleteRemoteOptions,
  GitBranchFastForwardOptions,
  GitBranchRenameOptions,
  GitBranchSetUpstreamOptions,
} from "../bridge/types";
import { GitError } from "./error";
import { GitRepositoryBase } from "./repository-base";
import { assertHasHead, collectDiscardPathsets, resolveCheckoutTarget } from "./repository-helpers";
import {
  type CommitCommandOptions,
  type CreateBranchOptions,
  type DiscardOptions,
  missingExecutorMethodError,
} from "./repository-support";

export abstract class GitRepositoryChanges extends GitRepositoryBase {
  status(signal?: AbortSignal): Promise<GitStatus> {
    return this.queue((queuedSignal) => this.readStatus(queuedSignal), signal);
  }

  stage(relPaths: readonly string[], signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      if (relPaths.length === 0) return;
      await this.runForPaths(["add"], relPaths, queuedSignal);
    }, signal);
  }

  unstage(relPaths: readonly string[], signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      if (relPaths.length === 0) return;
      await this.runForPaths(["reset", "-q"], relPaths, queuedSignal);
    }, signal);
  }

  stageContent(relPath: string, content: string, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const stageContent = this.executor.stageContent;
      if (!stageContent) throw missingExecutorMethodError("stageContent");
      return stageContent.call(this.executor, {
        cwd: this.topLevel,
        relPath,
        content,
        signal: queuedSignal,
      });
    }, signal);
  }

  discard(
    relPaths: readonly string[],
    options: DiscardOptions = {},
    signal?: AbortSignal,
  ): Promise<void> {
    return this.queue(async (queuedSignal) => {
      if (relPaths.length === 0) return;

      const status = await this.readStatus(queuedSignal);
      const pathsets = collectDiscardPathsets(status, relPaths, options);

      if (pathsets.resetIndexPaths.length > 0) {
        await this.runForPaths(["reset", "-q"], pathsets.resetIndexPaths, queuedSignal);
      }
      if (pathsets.restoreWorktreePaths.length > 0) {
        await this.runForPaths(
          ["restore", "--worktree"],
          pathsets.restoreWorktreePaths,
          queuedSignal,
        );
      }
      if (pathsets.restoreAllPaths.length > 0) {
        await this.runForPaths(
          ["restore", "--staged", "--worktree"],
          pathsets.restoreAllPaths,
          queuedSignal,
        );
      }
      if (pathsets.resetThenCleanPaths.length > 0) {
        await this.runForPaths(["reset", "-q"], pathsets.resetThenCleanPaths, queuedSignal);
        await this.runForPaths(["clean", "-f"], pathsets.resetThenCleanPaths, queuedSignal);
      }
      if (pathsets.cleanPaths.length > 0) {
        await this.runForPaths(["clean", "-f"], pathsets.cleanPaths, queuedSignal);
      }
    }, signal);
  }

  commit(
    message: string,
    options: CommitCommandOptions = {},
    signal?: AbortSignal,
  ): Promise<CommitResult> {
    return this.queue(async (queuedSignal) => {
      return this.commitWithinQueue(message, options, queuedSignal);
    }, signal);
  }

  commitAmend(
    message: string | undefined,
    options: Omit<CommitCommandOptions, "amend"> = {},
    signal?: AbortSignal,
  ): Promise<CommitResult> {
    return this.queue(async (queuedSignal) => {
      const status = await this.readStatus(queuedSignal);
      assertHasHead(status.branch);
      const inlineMessage = message?.trim();
      return this.commitWithinQueue(
        inlineMessage && inlineMessage.length > 0 ? inlineMessage : undefined,
        { ...options, amend: true, edit: !inlineMessage || inlineMessage.length === 0 },
        queuedSignal,
      );
    }, signal);
  }

  commitEmpty(
    message: string,
    options: Omit<CommitCommandOptions, "allowEmpty" | "edit"> = {},
    signal?: AbortSignal,
  ): Promise<CommitResult> {
    return this.queue(async (queuedSignal) => {
      return this.commitWithinQueue(message, { ...options, allowEmpty: true }, queuedSignal);
    }, signal);
  }

  undoLastCommit(signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      try {
        await this.run(["rev-parse", "--verify", "HEAD^"], queuedSignal);
      } catch (error) {
        if (error instanceof GitError) {
          throw new GitError("no-parent", "HEAD has no parent commit.", {
            argv: error.argv,
            stderr: error.stderr,
            stdout: error.stdout,
            cause: error,
          });
        }
        throw error;
      }

      await this.run(["reset", "--soft", "HEAD^"], queuedSignal);
    }, signal);
  }

  resetSoft(targetSha: string, signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      await this.run(["reset", "--soft", targetSha], queuedSignal);
    }, signal);
  }

  checkout(ref: string, signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      const branches = await this.readBranchList(queuedSignal);
      const target = resolveCheckoutTarget(ref, branches);

      if (target.kind === "local") {
        await this.run(["checkout", target.ref], queuedSignal);
        return;
      }
      await this.run(["checkout", "--track", target.remoteRef], queuedSignal);
    }, signal);
  }

  checkoutDetached(sha: string, signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      await this.run(["checkout", "--detach", sha], queuedSignal);
    }, signal);
  }

  checkoutTracking(remoteRef: string, signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      const trimmed = remoteRef.trim();
      if (trimmed.length === 0) {
        throw new GitError("unknown", "Tracking ref is required");
      }
      const slash = trimmed.indexOf("/");
      if (slash <= 0 || slash === trimmed.length - 1) {
        throw new GitError(
          "unknown",
          `Tracking ref must be in '<remote>/<branch>' form: ${trimmed}`,
        );
      }
      await this.run(["checkout", "--track", trimmed], queuedSignal);
    }, signal);
  }

  createBranch(
    name: string,
    checkoutOrOptions: boolean | CreateBranchOptions = false,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.queue((queuedSignal) => {
      const opts =
        typeof checkoutOrOptions === "boolean"
          ? { checkout: checkoutOrOptions }
          : checkoutOrOptions;
      const branchCreate = this.executor.branchCreate;
      if (!branchCreate) throw missingExecutorMethodError("branchCreate");
      return branchCreate.call(this.executor, {
        cwd: this.topLevel,
        name,
        checkout: opts.checkout,
        startRef: opts.startRef,
        signal: queuedSignal,
      } satisfies GitBranchCreateOptions);
    }, signal);
  }

  deleteBranch(name: string, force = false, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const branchDelete = this.executor.branchDelete;
      if (!branchDelete) throw missingExecutorMethodError("branchDelete");
      return branchDelete.call(this.executor, {
        cwd: this.topLevel,
        name,
        force,
        signal: queuedSignal,
      } satisfies GitBranchDeleteOptions);
    }, signal);
  }

  deleteRemoteBranch(remote: string, name: string, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const branchDeleteRemote = this.executor.branchDeleteRemote;
      if (!branchDeleteRemote) throw missingExecutorMethodError("branchDeleteRemote");
      return branchDeleteRemote.call(this.executor, {
        cwd: this.topLevel,
        remote,
        name,
        signal: queuedSignal,
      } satisfies GitBranchDeleteRemoteOptions);
    }, signal);
  }

  renameBranch(from: string, to: string, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const branchRename = this.executor.branchRename;
      if (!branchRename) throw missingExecutorMethodError("branchRename");
      return branchRename.call(this.executor, {
        cwd: this.topLevel,
        from,
        to,
        signal: queuedSignal,
      } satisfies GitBranchRenameOptions);
    }, signal);
  }

  setUpstream(branch: string, upstream: string | null, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const branchSetUpstream = this.executor.branchSetUpstream;
      if (!branchSetUpstream) throw missingExecutorMethodError("branchSetUpstream");
      return branchSetUpstream.call(this.executor, {
        cwd: this.topLevel,
        branch,
        upstream,
        signal: queuedSignal,
      } satisfies GitBranchSetUpstreamOptions);
    }, signal);
  }

  fastForwardBranch(
    branch: string,
    remote: string,
    remoteRef: string,
    signal?: AbortSignal,
  ): Promise<GitFastForwardResult> {
    return this.queue((queuedSignal) => {
      const branchFastForward = this.executor.branchFastForward;
      if (!branchFastForward) throw missingExecutorMethodError("branchFastForward");
      return branchFastForward.call(this.executor, {
        cwd: this.topLevel,
        branch,
        remote,
        remoteRef,
        signal: queuedSignal,
      } satisfies GitBranchFastForwardOptions);
    }, signal);
  }

  merge(
    branch: string,
    mode: GitMergeMode = "default",
    signal?: AbortSignal,
  ): Promise<GitMergeResult> {
    return this.queue((queuedSignal) => {
      const workflowMerge = this.executor.workflowMerge;
      if (!workflowMerge) throw missingExecutorMethodError("workflowMerge");
      return workflowMerge.call(this.executor, {
        cwd: this.topLevel,
        branch,
        mode,
        signal: queuedSignal,
      });
    }, signal);
  }

  rebase(onto: string, signal?: AbortSignal): Promise<GitRebaseResult> {
    return this.queue((queuedSignal) => {
      const workflowRebase = this.executor.workflowRebase;
      if (!workflowRebase) throw missingExecutorMethodError("workflowRebase");
      return workflowRebase.call(this.executor, { cwd: this.topLevel, onto, signal: queuedSignal });
    }, signal);
  }

  cherryPick(sha: string, signal?: AbortSignal): Promise<GitCherryPickResult> {
    return this.queue((queuedSignal) => {
      const workflowCherryPick = this.executor.workflowCherryPick;
      if (!workflowCherryPick) throw missingExecutorMethodError("workflowCherryPick");
      return workflowCherryPick.call(this.executor, {
        cwd: this.topLevel,
        sha,
        signal: queuedSignal,
      });
    }, signal);
  }

  abortOp(signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const workflowAbort = this.executor.workflowAbort;
      if (!workflowAbort) throw missingExecutorMethodError("workflowAbort");
      return workflowAbort.call(this.executor, { cwd: this.topLevel, signal: queuedSignal });
    }, signal);
  }

  continueOp(signal?: AbortSignal): Promise<GitContinueOpResult> {
    return this.queue((queuedSignal) => {
      const workflowContinue = this.executor.workflowContinue;
      if (!workflowContinue) throw missingExecutorMethodError("workflowContinue");
      return workflowContinue.call(this.executor, { cwd: this.topLevel, signal: queuedSignal });
    }, signal);
  }

  markResolved(relPaths: readonly string[], signal?: AbortSignal): Promise<GitMarkResolvedResult> {
    return this.queue((queuedSignal) => {
      const conflictMarkResolved = this.executor.conflictMarkResolved;
      if (!conflictMarkResolved) throw missingExecutorMethodError("conflictMarkResolved");
      return conflictMarkResolved.call(this.executor, {
        cwd: this.topLevel,
        relPaths,
        signal: queuedSignal,
      });
    }, signal);
  }
}
