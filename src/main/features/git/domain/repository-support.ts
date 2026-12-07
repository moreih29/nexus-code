import type { GitIgnoreAppendResult, GitStatus } from "../../../../shared/git/types";
import type { GitExpandedGroupKey, GitLogScope } from "../../../../shared/git/types-operations";
import { GitError } from "./error";

export interface GitLogArgs {
  readonly ref?: string;
  readonly scope?: GitLogScope;
  readonly afterSha?: string;
  readonly grep?: string;
  readonly skip?: number;
  readonly limit?: number;
}

export interface QueuedOperation {
  readonly controller: AbortController;
  readonly cleanup: () => void;
}

export interface DiscardOptions {
  readonly source?: GitExpandedGroupKey;
}

export interface CommitCommandOptions {
  readonly amend?: boolean;
  readonly allowEmpty?: boolean;
  readonly edit?: boolean;
  readonly sign?: boolean;
  readonly signoff?: boolean;
  readonly noVerify?: boolean;
}

export interface CreateBranchOptions {
  readonly checkout?: boolean;
  readonly startRef?: string;
}

export interface DiscardPathsets {
  readonly restoreAllPaths: string[];
  readonly restoreWorktreePaths: string[];
  readonly resetIndexPaths: string[];
  readonly resetThenCleanPaths: string[];
  readonly cleanPaths: string[];
}

export interface GitMetadataReader {
  metadata(
    gitDir: string,
    conflictCount: number,
    signal?: AbortSignal,
  ): Promise<{
    readonly operationState: GitStatus["operationState"];
    readonly lastFetchedAt: number | null;
  }>;
  addToGitignore(
    repoRoot: string,
    relPath: string,
    signal?: AbortSignal,
  ): Promise<GitIgnoreAppendResult>;
}

export function missingExecutorMethodError(method: string): GitError {
  return new GitError("unknown", `Git ${method} executor is unavailable`);
}
