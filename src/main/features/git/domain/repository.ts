import type { GitOpenFileAtHeadResult } from "../../../../shared/git/types";
import type {
  CommitDetail,
  CommitSearchResult,
  DiffChunk,
  DiffComplete,
  DiffSpec,
  GitChangeStats,
  LogChunk,
  LogComplete,
} from "../../../../shared/git/types-operations";
import { GitError } from "./error";
import { GitRepositoryRefs } from "./repository-refs";
import { type GitLogArgs, missingExecutorMethodError } from "./repository-support";

export type {
  CommitCommandOptions,
  CreateBranchOptions,
  DiscardOptions,
  DiscardPathsets,
  GitLogArgs,
  GitMetadataReader,
} from "./repository-support";

export class GitRepository extends GitRepositoryRefs {
  stash(message?: string, signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      const args = ["stash", "push"];
      if (message && message.trim().length > 0) args.push("-m", message);
      await this.run(args, queuedSignal);
    }, signal);
  }

  stashPop(signal?: AbortSignal): Promise<void> {
    return this.queue(async (queuedSignal) => {
      const stashPop = this.executor.stashPop;
      if (!stashPop) throw missingExecutorMethodError("stashPop");
      await stashPop.call(this.executor, { cwd: this.topLevel, signal: queuedSignal });
    }, signal);
  }

  listStashes(signal?: AbortSignal) {
    return this.queue((queuedSignal) => {
      const stashList = this.executor.stashList;
      if (!stashList) throw missingExecutorMethodError("stashList");
      return stashList.call(this.executor, { cwd: this.topLevel, signal: queuedSignal });
    }, signal);
  }

  applyStash(index: number, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const stashApply = this.executor.stashApply;
      if (!stashApply) throw missingExecutorMethodError("stashApply");
      return stashApply.call(this.executor, {
        cwd: this.topLevel,
        index,
        signal: queuedSignal,
      });
    }, signal);
  }

  dropStash(index: number, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const stashDrop = this.executor.stashDrop;
      if (!stashDrop) throw missingExecutorMethodError("stashDrop");
      return stashDrop.call(this.executor, {
        cwd: this.topLevel,
        index,
        signal: queuedSignal,
      });
    }, signal);
  }

  async *showStash(index: number, signal?: AbortSignal) {
    return yield* this.queueStream((queuedSignal) => {
      const stashShow = this.executor.stashShow;
      if (!stashShow) throw missingExecutorMethodError("stashShow");
      return stashShow.call(this.executor, {
        cwd: this.topLevel,
        index,
        signal: queuedSignal,
      });
    }, signal);
  }

  stashGroup(paths: readonly string[], message?: string, signal?: AbortSignal): Promise<void> {
    return this.queue((queuedSignal) => {
      const stashGroup = this.executor.stashGroup;
      if (!stashGroup) throw missingExecutorMethodError("stashGroup");
      return stashGroup.call(this.executor, {
        cwd: this.topLevel,
        paths,
        message,
        signal: queuedSignal,
      });
    }, signal);
  }

  getFileContent(ref: string, relPath: string, signal?: AbortSignal): Promise<string> {
    return this.queue(async (queuedSignal) => {
      if (ref === "WORKING") {
        throw new GitError("unknown", "Working-tree content is read through the filesystem");
      }
      if (relPath.trim().length === 0) throw new GitError("unknown", "File path is required");
      const objectSpec = ref === "INDEX" ? `:${relPath}` : `${ref}:${relPath}`;
      const { stdout } = await this.run(["show", "--no-ext-diff", objectSpec], queuedSignal);
      return stdout;
    }, signal);
  }

  openFileAtHead(relPath: string, signal?: AbortSignal): Promise<GitOpenFileAtHeadResult> {
    return this.queue((queuedSignal) => this.readHeadBlobAsText(relPath, queuedSignal), signal);
  }

  async *getFileBlob(ref: string, relPath: string, signal?: AbortSignal) {
    return yield* this.queueStream((queuedSignal) => {
      const blob = this.executor.blob;
      if (!blob) throw missingExecutorMethodError("blob");
      return blob.call(this.executor, {
        cwd: this.topLevel,
        ref,
        relPath,
        signal: queuedSignal,
      });
    }, signal);
  }

  addToGitignore(relPath: string, signal?: AbortSignal) {
    return this.queue(
      (queuedSignal) => this.metadataReader.addToGitignore(this.topLevel, relPath, queuedSignal),
      signal,
    );
  }

  async checkIgnore(relPaths: readonly string[], signal?: AbortSignal): Promise<string[]> {
    if (relPaths.length === 0) return [];
    return this.queue(async (queuedSignal) => {
      try {
        const checkedPaths = new Map(
          relPaths.map((file) => [file.startsWith(":") ? `./${file}` : file, file]),
        );
        const { stdout } = await this.run(
          ["-c", "core.quotePath=false", "check-ignore", "--", ...checkedPaths.keys()],
          queuedSignal,
        );
        return stdout
          .split("\n")
          .map((line) => line.trimEnd())
          .filter((p) => p.length > 0)
          .map((file) => checkedPaths.get(file) ?? file);
      } catch (err) {
        if (err instanceof GitError && err.exitCode === 1) return [];
        throw err;
      }
    }, signal);
  }

  async *diff(
    spec: DiffSpec,
    signal?: AbortSignal,
  ): AsyncGenerator<DiffChunk, DiffComplete, unknown> {
    return yield* this.queueStream((queuedSignal) => this.streamDiff(spec, queuedSignal), signal);
  }

  async *log(args: GitLogArgs = {}, signal?: AbortSignal): AsyncGenerator<LogChunk, LogComplete> {
    return yield* this.queueStream((queuedSignal) => this.streamLog(args, queuedSignal), signal);
  }

  commitDetail(sha: string, signal?: AbortSignal): Promise<CommitDetail> {
    return this.queue((queuedSignal) => this.readCommitDetail(sha, queuedSignal), signal);
  }

  changeStats(base: string | undefined, signal?: AbortSignal): Promise<GitChangeStats> {
    return this.queue((queuedSignal) => {
      const changeStats = this.executor.changeStats;
      if (!changeStats) throw missingExecutorMethodError("changeStats");
      return changeStats.call(this.executor, { cwd: this.topLevel, base, signal: queuedSignal });
    }, signal);
  }

  searchCommits(query: string, limit = 50, signal?: AbortSignal): Promise<CommitSearchResult> {
    return this.queue(async (queuedSignal) => {
      const trimmed = query.trim();
      if (trimmed.length === 0) return { kind: "grep", entries: [] };

      if (/^[0-9a-f]{4,40}$/i.test(trimmed)) {
        const { stdout } = await this.resolveCommitPrefix(trimmed, queuedSignal);
        const sha = stdout.trim();
        if (!sha) throw new GitError("ref-not-found", `No commit found for '${trimmed}'.`);
        return { kind: "sha", detail: await this.readCommitDetail(sha, queuedSignal) };
      }

      return {
        kind: "grep",
        entries: await this.readLogEntries({ grep: trimmed, limit }, queuedSignal),
      };
    }, signal);
  }
}
