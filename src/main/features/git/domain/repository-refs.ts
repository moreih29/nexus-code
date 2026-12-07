import { isAllowedGitRemoteUrl } from "../../../../shared/git/remote-validation";
import type {
  BranchList,
  GitSyncResult,
  PullResult,
  PushResult,
} from "../../../../shared/git/types";
import type { RemoteTag, Tag } from "../../../../shared/git/types-operations";
import { GitError } from "./error";
import { GitRepositoryChanges } from "./repository-changes";
import { assertHasHead, gitSyncErrorFromGitError, isAbortError } from "./repository-helpers";
import { missingExecutorMethodError } from "./repository-support";

export abstract class GitRepositoryRefs extends GitRepositoryChanges {
  addWorktree(
    worktreePath: string,
    branch: string,
    base = "HEAD",
    signal?: AbortSignal,
  ): Promise<void> {
    return this.queue(async (queuedSignal) => {
      await this.run(["worktree", "add", "-b", branch, "--", worktreePath, base], queuedSignal);
    }, signal);
  }

  worktreeHasChanges(worktreePath: string, signal?: AbortSignal): Promise<boolean> {
    return this.queue(async (queuedSignal) => {
      const { stdout } = await this.run(
        ["-C", worktreePath, "status", "--porcelain", "--untracked-files=normal"],
        queuedSignal,
      );
      return stdout.trim() !== "";
    }, signal);
  }

  worktreeBranch(worktreePath: string, signal?: AbortSignal): Promise<string | null> {
    return this.queue(async (queuedSignal) => {
      try {
        const { stdout } = await this.run(
          ["-C", worktreePath, "symbolic-ref", "--quiet", "--short", "HEAD"],
          queuedSignal,
        );
        return stdout.trim() || null;
      } catch (error) {
        if (error instanceof GitError) return null;
        throw error;
      }
    }, signal);
  }

  hasBranch(name: string, signal?: AbortSignal): Promise<boolean> {
    return this.queue(async (queuedSignal) => {
      try {
        await this.run(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], queuedSignal);
        return true;
      } catch (error) {
        if (error instanceof GitError) return false;
        throw error;
      }
    }, signal);
  }

  branchRenamedFrom(name: string, from: string, signal?: AbortSignal): Promise<boolean> {
    return this.queue(async (queuedSignal) => {
      try {
        const { stdout } = await this.run(
          ["reflog", "show", "--format=%gs", `refs/heads/${name}`, "--"],
          queuedSignal,
        );
        const renamed = `Branch: renamed refs/heads/${from} to refs/heads/`;
        return stdout.split("\n").some((line) => line.startsWith(renamed));
      } catch (error) {
        if (error instanceof GitError) return false;
        throw error;
      }
    }, signal);
  }

  pruneWorktrees(signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      await this.run(["worktree", "prune"], queuedSignal);
    }, signal);
  }

  removeWorktree(worktreePath: string, force = false, signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      await this.run(
        ["worktree", "remove", ...(force ? ["--force"] : []), "--", worktreePath],
        queuedSignal,
      );
    }, signal);
  }

  listBranches(signal?: AbortSignal): Promise<BranchList> {
    return this.queue(async (queuedSignal) => this.readBranchList(queuedSignal), signal);
  }

  listTags(signal?: AbortSignal): Promise<Tag[]> {
    return this.queue((queuedSignal) => {
      const tagList = this.executor.tagList;
      if (!tagList) throw missingExecutorMethodError("tagList");
      return tagList.call(this.executor, { cwd: this.topLevel, signal: queuedSignal });
    }, signal);
  }

  listRemoteTags(remote: string, signal?: AbortSignal): Promise<RemoteTag[]> {
    return this.queue((queuedSignal) => {
      const tagListRemote = this.executor.tagListRemote;
      if (!tagListRemote) throw missingExecutorMethodError("tagListRemote");
      return tagListRemote.call(this.executor, {
        cwd: this.topLevel,
        remote,
        signal: queuedSignal,
      });
    }, signal);
  }

  createTag(
    name: string,
    options: { readonly ref?: string; readonly message?: string } = {},
    signal?: AbortSignal,
  ): Promise<void> {
    return this.queue((queuedSignal) => {
      const tagCreate = this.executor.tagCreate;
      if (!tagCreate) throw missingExecutorMethodError("tagCreate");
      return tagCreate.call(this.executor, {
        cwd: this.topLevel,
        name,
        ref: options.ref,
        message: options.message,
        signal: queuedSignal,
      });
    }, signal);
  }

  deleteTag(name: string, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const tagDelete = this.executor.tagDelete;
      if (!tagDelete) throw missingExecutorMethodError("tagDelete");
      return tagDelete.call(this.executor, { cwd: this.topLevel, name, signal: queuedSignal });
    }, signal);
  }

  deleteRemoteTag(remote: string, name: string, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const tagDeleteRemote = this.executor.tagDeleteRemote;
      if (!tagDeleteRemote) throw missingExecutorMethodError("tagDeleteRemote");
      return tagDeleteRemote.call(this.executor, {
        cwd: this.topLevel,
        remote,
        name,
        signal: queuedSignal,
      });
    }, signal);
  }

  pushTags(remote?: string, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const tagPush = this.executor.tagPush;
      if (!tagPush) throw missingExecutorMethodError("tagPush");
      return tagPush.call(this.executor, {
        cwd: this.topLevel,
        remote: remote?.trim() || undefined,
        signal: queuedSignal,
      });
    }, signal);
  }

  addRemote(name: string, url: string, signal?: AbortSignal): Promise<void> {
    if (!isAllowedGitRemoteUrl(url)) {
      return Promise.reject(
        new GitError(
          "remote-url-invalid",
          "Remote URL must start with https://, git@, ssh://, or file://.",
        ),
      );
    }
    return this.queue((queuedSignal) => {
      const remoteAdd = this.executor.remoteAdd;
      if (!remoteAdd) throw missingExecutorMethodError("remoteAdd");
      return remoteAdd.call(this.executor, {
        cwd: this.topLevel,
        name,
        url,
        signal: queuedSignal,
      });
    }, signal);
  }

  removeRemote(name: string, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const remoteRemove = this.executor.remoteRemove;
      if (!remoteRemove) throw missingExecutorMethodError("remoteRemove");
      return remoteRemove.call(this.executor, { cwd: this.topLevel, name, signal: queuedSignal });
    }, signal);
  }

  fetch(remote?: string, signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      const trimmed = remote?.trim();
      const args = trimmed && trimmed.length > 0 ? ["fetch", trimmed] : ["fetch"];
      await this.runWithHelpers(args, queuedSignal, { askpass: true });
    }, signal);
  }

  fetchAll(options: { interactive?: boolean } = {}, signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      const args = ["fetch", "--all", "--prune"];
      if (options.interactive) {
        await this.runWithHelpers(args, queuedSignal, { askpass: true });
        return;
      }
      await this.run(args, queuedSignal);
    }, signal);
  }

  pull(signal?: AbortSignal): Promise<PullResult> {
    return this.queue(async (queuedSignal) => {
      const executorPull = this.executor.pull;
      if (!executorPull) throw missingExecutorMethodError("pull");
      return executorPull.call(this.executor, { cwd: this.topLevel, signal: queuedSignal });
    }, signal);
  }

  push(force = false, publish = false, signal?: AbortSignal): Promise<PushResult> {
    return this.queue(async (queuedSignal) => {
      const executorPush = this.executor.push;
      if (!executorPush) throw missingExecutorMethodError("push");

      if (publish) {
        const status = await this.readStatus(queuedSignal);
        assertHasHead(status.branch);
        const branch = status.branch;
        if (!branch) throw new Error("unreachable: assertHasHead would have thrown");

        const remote = status.capabilities.remotes[0];
        if (!remote) {
          throw new GitError("no-remote", "No git remote configured.", {
            hint: { kind: "add-remote" },
          });
        }

        const args = force
          ? ["push", "--force-with-lease", "-u", remote, branch.current]
          : ["push", "-u", remote, branch.current];
        return executorPush.call(this.executor, { cwd: this.topLevel, args, signal: queuedSignal });
      }

      return executorPush.call(this.executor, {
        cwd: this.topLevel,
        force,
        signal: queuedSignal,
      });
    }, signal);
  }

  sync(signal?: AbortSignal): Promise<GitSyncResult> {
    return this.queue(async (queuedSignal) => {
      const executorPull = this.executor.pull;
      if (!executorPull) throw missingExecutorMethodError("pull");
      const executorPush = this.executor.push;
      if (!executorPush) throw missingExecutorMethodError("push");

      try {
        await executorPull.call(this.executor, { cwd: this.topLevel, signal: queuedSignal });
      } catch (error) {
        if (isAbortError(error)) return { pulled: "cancelled", pushed: "skipped" };
        if (error instanceof GitError) {
          return {
            pulled: "error",
            pushed: "skipped",
            pullError: gitSyncErrorFromGitError(error),
          };
        }
        throw error;
      }

      await executorPush.call(this.executor, { cwd: this.topLevel, signal: queuedSignal });
      return { pulled: "ok", pushed: "ok" };
    }, signal);
  }
}
