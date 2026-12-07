import type {
  BranchList,
  CommitResult,
  GitOpenFileAtHeadResult,
  GitStatus,
} from "../../../../shared/git/types";
import type {
  CommitDetail,
  DiffChunk,
  DiffComplete,
  DiffSpec,
  LogChunk,
  LogComplete,
  LogEntry,
} from "../../../../shared/git/types-operations";
import type { GitExecutor, RunGitResult } from "../bridge/types";
import { readHeadBlobAsText } from "./blob-text-decode";
import { GitError } from "./error";
import { type BuildHelperEnvOptions, buildHelperEnv } from "./helpers/launcher";
import { buildCommitArgs, noop, parseBranchLines, throwIfAborted } from "./repository-helpers";

import {
  type CommitCommandOptions,
  type GitLogArgs,
  type GitMetadataReader,
  missingExecutorMethodError,
  type QueuedOperation,
} from "./repository-support";

export abstract class GitRepositoryBase {
  readonly workspaceId: string;

  readonly topLevel: string;

  readonly gitDir: string;

  readonly gitVersion: string | null;

  protected readonly binPath: string;

  protected readonly operationControllers = new Set<AbortController>();

  protected queueTail: Promise<void> = Promise.resolve();

  protected disposed = false;

  constructor(
    workspaceId: string,
    topLevel: string,
    gitDir: string,
    bin: { readonly path: string; readonly version?: string | null } | string | null,
    protected readonly executor: GitExecutor,
    protected readonly metadataReader: GitMetadataReader,
  ) {
    this.workspaceId = workspaceId;
    this.topLevel = topLevel;
    this.gitDir = gitDir;
    this.binPath = typeof bin === "string" ? bin : (bin?.path ?? "git");
    this.gitVersion = typeof bin === "string" ? null : (bin?.version ?? null);
  }

  refreshStatus(signal?: AbortSignal): Promise<GitStatus> {
    return this.status(signal);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const controller of this.operationControllers) {
      controller.abort();
    }
  }

  protected queue<T>(run: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const operation = this.createQueuedOperation(signal);
    const task = this.queueTail.then(async () => {
      throwIfAborted(operation.controller.signal);
      return run(operation.controller.signal);
    });

    this.queueTail = task.then(noop, noop);

    return task.finally(operation.cleanup);
  }

  protected async *queueStream<T, R>(
    run: (signal: AbortSignal) => AsyncGenerator<T, R, unknown>,
    signal?: AbortSignal,
  ): AsyncGenerator<T, R, unknown> {
    const operation = this.createQueuedOperation(signal);
    const previous = this.queueTail;
    let release!: () => void;
    const completion = new Promise<void>((resolve) => {
      release = resolve;
    });

    this.queueTail = previous.then(
      () => completion,
      () => completion,
    );

    let tornDown = false;
    const tearDown = (): void => {
      if (tornDown) return;
      tornDown = true;
      signal?.removeEventListener("abort", tearDown);
      operation.cleanup();
      release();
    };
    signal?.addEventListener("abort", tearDown, { once: true });

    try {
      await previous;
      throwIfAborted(operation.controller.signal);
      return yield* run(operation.controller.signal);
    } finally {
      tearDown();
    }
  }

  protected createQueuedOperation(signal?: AbortSignal): QueuedOperation {
    const controller = new AbortController();
    const abort = (): void => controller.abort();

    if (this.disposed || signal?.aborted) {
      controller.abort();
    } else {
      signal?.addEventListener("abort", abort, { once: true });
    }

    this.operationControllers.add(controller);

    return {
      controller,
      cleanup: () => {
        signal?.removeEventListener("abort", abort);
        this.operationControllers.delete(controller);
      },
    };
  }

  protected run(
    args: readonly string[],
    signal: AbortSignal,
    env?: NodeJS.ProcessEnv,
  ): Promise<RunGitResult> {
    throwIfAborted(signal);
    return this.executor.run({
      bin: this.binPath,
      cwd: this.topLevel,
      args,
      ...(env ? { env } : {}),
      interactive: false,
      signal,
    });
  }

  protected runForPaths(
    args: readonly string[],
    paths: readonly string[],
    signal: AbortSignal,
  ): Promise<RunGitResult> {
    return this.run([...args, "--", ...paths], signal, { GIT_LITERAL_PATHSPECS: "1" });
  }

  protected runWithHelpers(
    args: readonly string[],
    signal: AbortSignal,
    helpers: BuildHelperEnvOptions,
  ): Promise<RunGitResult> {
    throwIfAborted(signal);
    return this.executor.run({
      bin: this.binPath,
      cwd: this.topLevel,
      args,
      env: buildHelperEnv({ ...helpers, workspaceId: this.workspaceId }),
      interactive: true,
      signal,
    });
  }

  protected async commitWithinQueue(
    message: string | undefined,
    options: CommitCommandOptions,
    signal: AbortSignal,
  ): Promise<CommitResult> {
    const args = buildCommitArgs(message, options);
    const needsEditor = options.edit === true && message === undefined;

    if (needsEditor) {
      await this.runWithHelpers(args, signal, { editor: true });
    } else {
      await this.run(args, signal);
    }

    const { stdout } = await this.run(["rev-parse", "HEAD"], signal);
    return { sha: stdout.trim() };
  }

  protected async readStatus(signal: AbortSignal): Promise<GitStatus> {
    const status = this.executor.status;
    if (!status) throw missingExecutorMethodError("status");
    return status.call(this.executor, {
      cwd: this.topLevel,
      untracked: "all",
      renames: true,
      signal,
    });
  }

  protected async readHeadBlobAsText(
    relPath: string,
    signal: AbortSignal,
  ): Promise<GitOpenFileAtHeadResult> {
    return readHeadBlobAsText({
      executor: this.executor,
      topLevel: this.topLevel,
      relPath,
      signal,
    });
  }

  protected async readBranchList(signal: AbortSignal): Promise<BranchList> {
    const status = await this.readStatus(signal);
    const local = await this.run(["branch", "--format=%(refname:short)", "--list"], signal);
    const remote = await this.run(["branch", "--format=%(refname:lstrip=2)", "--remotes"], signal);
    return {
      current: status.branch,
      local: parseBranchLines(local.stdout),
      remote: parseBranchLines(remote.stdout).filter((name) => !name.endsWith("/HEAD")),
    };
  }

  protected async *streamDiff(
    spec: DiffSpec,
    signal: AbortSignal,
  ): AsyncGenerator<DiffChunk, DiffComplete, unknown> {
    const diff = this.executor.diff;
    if (!diff) throw missingExecutorMethodError("diff");
    return yield* diff.call(this.executor, {
      cwd: this.topLevel,
      spec,
      signal,
    });
  }

  protected async *streamLog(
    logArgs: GitLogArgs,
    signal: AbortSignal,
  ): AsyncGenerator<LogChunk, LogComplete> {
    const log = this.executor.log;
    if (!log) throw missingExecutorMethodError("log");
    return yield* log.call(this.executor, {
      cwd: this.topLevel,
      ref: logArgs.ref,
      scope: logArgs.scope,
      afterSha: logArgs.afterSha,
      grep: logArgs.grep,
      skip: logArgs.skip,
      limit: logArgs.limit,
      signal,
    });
  }

  protected async readCommitDetail(sha: string, signal: AbortSignal): Promise<CommitDetail> {
    const commitDetail = this.executor.commitDetail;
    if (!commitDetail) throw missingExecutorMethodError("commitDetail");
    return commitDetail.call(this.executor, { cwd: this.topLevel, sha, signal });
  }

  protected async resolveCommitPrefix(
    shaPrefix: string,
    signal: AbortSignal,
  ): Promise<RunGitResult> {
    try {
      return await this.run(["rev-parse", "--verify", `${shaPrefix}^{commit}`], signal);
    } catch (error) {
      if (error instanceof GitError) {
        throw new GitError("ref-not-found", `No commit found for '${shaPrefix}'.`, {
          argv: error.argv,
          stderr: error.stderr,
          stdout: error.stdout,
          cause: error,
        });
      }
      throw error;
    }
  }

  protected async readLogEntries(logArgs: GitLogArgs, signal: AbortSignal): Promise<LogEntry[]> {
    const entries: LogEntry[] = [];
    for await (const chunk of this.streamLog(logArgs, signal)) {
      entries.push(...chunk.entries);
    }
    return entries;
  }

  abstract status(signal?: AbortSignal): Promise<GitStatus>;
}
