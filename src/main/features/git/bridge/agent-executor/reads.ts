import { randomUUID } from "node:crypto";
import {
  AgentGitAddToGitignoreResultSchema,
  AgentGitBlobChunkPayloadSchema,
  AgentGitBlobResultSchema,
  AgentGitChangeStatsParamsSchema,
  AgentGitChangeStatsResultSchema,
  AgentGitCommitDetailParamsSchema,
  AgentGitCommitDetailResultSchema,
  AgentGitDiffChunkPayloadSchema,
  AgentGitDiffResultSchema,
  AgentGitLogBatchPayloadSchema,
  AgentGitLogResultSchema,
  AgentGitMetadataResultSchema,
  AgentGitStageContentParamsSchema,
  AgentGitStatusResultSchema,
  GIT_ADD_TO_GITIGNORE_METHOD,
  GIT_BLOB_CHUNK_EVENT,
  GIT_BLOB_METHOD,
  GIT_CHANGE_STATS_METHOD,
  GIT_COMMIT_DETAIL_METHOD,
  GIT_DIFF_CHUNK_EVENT,
  GIT_DIFF_METHOD,
  GIT_LOG_BATCH_EVENT,
  GIT_LOG_METHOD,
  GIT_METADATA_METHOD,
  GIT_STAGE_CONTENT_METHOD,
  GIT_STASH_APPLY_METHOD,
  GIT_STASH_DROP_METHOD,
  GIT_STASH_GROUP_METHOD,
  GIT_STASH_LIST_METHOD,
  GIT_STASH_POP_METHOD,
  GIT_STASH_SHOW_CHUNK_EVENT,
  GIT_STASH_SHOW_METHOD,
  GIT_STATUS_METHOD,
} from "../../../../../shared/git/protocol";
import {
  AgentGitRemoteAddParamsSchema,
  AgentGitRemoteRemoveParamsSchema,
  AgentGitStashApplyParamsSchema,
  AgentGitStashApplyResultSchema,
  AgentGitStashDropParamsSchema,
  AgentGitStashGroupParamsSchema,
  AgentGitStashListParamsSchema,
  AgentGitStashListResultSchema,
  AgentGitStashPopParamsSchema,
  AgentGitStashShowChunkPayloadSchema,
  AgentGitStashShowParamsSchema,
  AgentGitStashShowResultSchema,
  AgentGitTagCreateParamsSchema,
  AgentGitTagDeleteParamsSchema,
  AgentGitTagDeleteRemoteParamsSchema,
  AgentGitTagListParamsSchema,
  AgentGitTagListRemoteParamsSchema,
  AgentGitTagListRemoteResultSchema,
  AgentGitTagListResultSchema,
  AgentGitTagPushParamsSchema,
  GIT_REMOTE_ADD_METHOD,
  GIT_REMOTE_REMOVE_METHOD,
  GIT_TAG_CREATE_METHOD,
  GIT_TAG_DELETE_METHOD,
  GIT_TAG_DELETE_REMOTE_METHOD,
  GIT_TAG_LIST_METHOD,
  GIT_TAG_LIST_REMOTE_METHOD,
  GIT_TAG_PUSH_METHOD,
} from "../../../../../shared/git/protocol-stash";
import type {
  GitBlobChunk,
  GitBlobComplete,
  GitIgnoreAppendResult,
  GitStatus,
} from "../../../../../shared/git/types";
import type {
  CommitDetail,
  DiffChunk,
  DiffComplete,
  GitChangeStats,
  LogChunk,
  LogComplete,
  RemoteTag,
  StashEntry,
  Tag,
} from "../../../../../shared/git/types-operations";
import { parseAgentResult } from "../../../fs/bridge/agent-provider";
import { GitError } from "../../domain/error";
import type {
  GitBlobOptions,
  GitChangeStatsOptions,
  GitCommitDetailOptions,
  GitDiffOptions,
  GitLogOptions,
  GitRemoteAddOptions,
  GitRemoteRemoveOptions,
  GitStageContentOptions,
  GitStashApplyOptions,
  GitStashDropOptions,
  GitStashGroupOptions,
  GitStashListOptions,
  GitStashPopOptions,
  GitStashShowOptions,
  GitStatusOptions,
  GitTagCreateOptions,
  GitTagDeleteOptions,
  GitTagDeleteRemoteOptions,
  GitTagListOptions,
  GitTagListRemoteOptions,
  GitTagPushOptions,
} from "../types";
import { AgentGitExecutorBase } from "./base";
import { throwIfAborted } from "./queue";
import {
  blobParams,
  callGit,
  diffParams,
  type GitMetadataResult,
  INTERACTIVE_CALL_OPTIONS,
  logParams,
  statusParams,
  toPlainUint8Array,
} from "./support";

export abstract class AgentGitExecutorReads extends AgentGitExecutorBase {
  async status(options: GitStatusOptions): Promise<GitStatus> {
    throwIfAborted(options.signal);
    const result = await callGit(this.provider(), GIT_STATUS_METHOD, statusParams(options));
    throwIfAborted(options.signal);
    return parseAgentResult<GitStatus>(AgentGitStatusResultSchema, result);
  }

  async *log(options: GitLogOptions): AsyncGenerator<LogChunk, LogComplete, unknown> {
    const streamId = randomUUID();
    const provider = this.provider();
    return yield* this.streamAgentEvents<LogChunk, LogComplete>({
      signal: options.signal,
      provider,
      streamId,
      eventName: GIT_LOG_BATCH_EVENT,
      methodName: GIT_LOG_METHOD,
      params: logParams(options, streamId),
      parseEvent: (payload) => {
        const parsed = AgentGitLogBatchPayloadSchema.safeParse(payload);
        if (!parsed.success || parsed.data.streamId !== streamId) return null;
        return { entries: parsed.data.entries };
      },
      parseComplete: (result) => parseAgentResult(AgentGitLogResultSchema, result),
    });
  }

  async *diff(options: GitDiffOptions): AsyncGenerator<DiffChunk, DiffComplete, unknown> {
    const streamId = randomUUID();
    const provider = this.provider();
    return yield* this.streamAgentEvents<DiffChunk, DiffComplete>({
      signal: options.signal,
      provider,
      streamId,
      eventName: GIT_DIFF_CHUNK_EVENT,
      methodName: GIT_DIFF_METHOD,
      params: diffParams(options, streamId),
      parseEvent: (payload) => {
        const parsed = AgentGitDiffChunkPayloadSchema.safeParse(payload);
        if (!parsed.success || parsed.data.streamId !== streamId) return null;
        return { text: parsed.data.text };
      },
      parseComplete: (result) => parseAgentResult(AgentGitDiffResultSchema, result),
    });
  }

  async *blob(options: GitBlobOptions): AsyncGenerator<GitBlobChunk, GitBlobComplete, unknown> {
    const streamId = randomUUID();
    const provider = this.provider();
    return yield* this.streamAgentEvents<GitBlobChunk, GitBlobComplete>({
      signal: options.signal,
      provider,
      streamId,
      eventName: GIT_BLOB_CHUNK_EVENT,
      methodName: GIT_BLOB_METHOD,
      params: blobParams(options, streamId),
      parseEvent: (payload) => {
        const parsed = AgentGitBlobChunkPayloadSchema.safeParse(payload);
        if (!parsed.success || parsed.data.streamId !== streamId) return null;
        return { chunk: toPlainUint8Array(Buffer.from(parsed.data.chunk, "base64")) };
      },
      parseComplete: (result) => {
        const parsed = parseAgentResult(AgentGitBlobResultSchema, result);
        return { bytes: parsed.size };
      },
    });
  }

  async commitDetail(options: GitCommitDetailOptions): Promise<CommitDetail> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_COMMIT_DETAIL_METHOD,
      AgentGitCommitDetailParamsSchema.parse({ cwd: options.cwd, sha: options.sha }),
    );
    throwIfAborted(options.signal);
    return parseAgentResult(AgentGitCommitDetailResultSchema, result);
  }

  async changeStats(options: GitChangeStatsOptions): Promise<GitChangeStats> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_CHANGE_STATS_METHOD,
      AgentGitChangeStatsParamsSchema.parse({ cwd: options.cwd, base: options.base }),
    );
    throwIfAborted(options.signal);
    return parseAgentResult(AgentGitChangeStatsResultSchema, result);
  }

  async stashList(options: GitStashListOptions): Promise<StashEntry[]> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_STASH_LIST_METHOD,
      AgentGitStashListParamsSchema.parse({ cwd: options.cwd }),
    );
    throwIfAborted(options.signal);
    return parseAgentResult(AgentGitStashListResultSchema, result);
  }

  async stashApply(options: GitStashApplyOptions): Promise<void> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_STASH_APPLY_METHOD,
      AgentGitStashApplyParamsSchema.parse({ cwd: options.cwd, index: options.index }),
    );
    throwIfAborted(options.signal);
    const parsed = parseAgentResult(AgentGitStashApplyResultSchema, result);
    if (parsed.errorKind) {
      throw new GitError(
        parsed.errorKind,
        parsed.errorMessage ?? `git stash apply stash@{${options.index}} failed`,
        { argv: ["stash", "apply", `stash@{${options.index}}`] },
      );
    }
  }

  async stashDrop(options: GitStashDropOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_STASH_DROP_METHOD,
      AgentGitStashDropParamsSchema.parse({ cwd: options.cwd, index: options.index }),
    );
    throwIfAborted(options.signal);
  }

  async stashPop(options: GitStashPopOptions): Promise<void> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_STASH_POP_METHOD,
      AgentGitStashPopParamsSchema.parse({ cwd: options.cwd }),
    );
    throwIfAborted(options.signal);
    const parsed = parseAgentResult(AgentGitStashApplyResultSchema, result);
    if (parsed.errorKind) {
      throw new GitError(parsed.errorKind, parsed.errorMessage ?? "git stash pop failed", {
        argv: ["stash", "pop"],
      });
    }
  }

  async *stashShow(options: GitStashShowOptions): AsyncGenerator<DiffChunk, DiffComplete, unknown> {
    const streamId = randomUUID();
    const provider = this.provider();
    return yield* this.streamAgentEvents<DiffChunk, DiffComplete>({
      signal: options.signal,
      provider,
      streamId,
      eventName: GIT_STASH_SHOW_CHUNK_EVENT,
      methodName: GIT_STASH_SHOW_METHOD,
      params: AgentGitStashShowParamsSchema.parse({
        cwd: options.cwd,
        streamId,
        index: options.index,
        maxChunkBytes: options.maxChunkBytes,
      }),
      parseEvent: (payload) => {
        const parsed = AgentGitStashShowChunkPayloadSchema.safeParse(payload);
        if (!parsed.success || parsed.data.streamId !== streamId) return null;
        return { text: parsed.data.text };
      },
      parseComplete: (result) => parseAgentResult(AgentGitStashShowResultSchema, result),
    });
  }

  async stashGroup(options: GitStashGroupOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_STASH_GROUP_METHOD,
      AgentGitStashGroupParamsSchema.parse({
        cwd: options.cwd,
        message: options.message,
        paths: [...options.paths],
      }),
    );
    throwIfAborted(options.signal);
  }

  async metadata(
    gitDir: string,
    conflictCount: number,
    signal?: AbortSignal,
  ): Promise<GitMetadataResult> {
    throwIfAborted(signal);
    const result = await callGit(this.provider(), GIT_METADATA_METHOD, {
      gitDir,
      conflictCount,
    });
    throwIfAborted(signal);
    return parseAgentResult(AgentGitMetadataResultSchema, result);
  }

  async addToGitignore(
    repoRoot: string,
    relPath: string,
    signal?: AbortSignal,
  ): Promise<GitIgnoreAppendResult> {
    throwIfAborted(signal);
    const result = await callGit(this.provider(), GIT_ADD_TO_GITIGNORE_METHOD, {
      repoRoot,
      relPath,
    });
    throwIfAborted(signal);
    return parseAgentResult(AgentGitAddToGitignoreResultSchema, result);
  }

  async tagList(options: GitTagListOptions): Promise<Tag[]> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_TAG_LIST_METHOD,
      AgentGitTagListParamsSchema.parse({ cwd: options.cwd }),
    );
    throwIfAborted(options.signal);
    return parseAgentResult(AgentGitTagListResultSchema, result);
  }

  async tagListRemote(options: GitTagListRemoteOptions): Promise<RemoteTag[]> {
    const result = await this.withInteractiveRun(options.signal, (provider, runId) =>
      callGit(
        provider,
        GIT_TAG_LIST_REMOTE_METHOD,
        AgentGitTagListRemoteParamsSchema.parse({
          cwd: options.cwd,
          remote: options.remote,
          runId,
        }),
        INTERACTIVE_CALL_OPTIONS,
      ),
    );
    return parseAgentResult(AgentGitTagListRemoteResultSchema, result);
  }

  async tagCreate(options: GitTagCreateOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_TAG_CREATE_METHOD,
      AgentGitTagCreateParamsSchema.parse({
        cwd: options.cwd,
        name: options.name,
        ref: options.ref,
        message: options.message,
      }),
    );
    throwIfAborted(options.signal);
  }

  async tagDelete(options: GitTagDeleteOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_TAG_DELETE_METHOD,
      AgentGitTagDeleteParamsSchema.parse({ cwd: options.cwd, name: options.name }),
    );
    throwIfAborted(options.signal);
  }

  async stageContent(options: GitStageContentOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_STAGE_CONTENT_METHOD,
      AgentGitStageContentParamsSchema.parse({
        cwd: options.cwd,
        relPath: options.relPath,
        content: options.content,
      }),
    );
    throwIfAborted(options.signal);
  }

  async tagDeleteRemote(options: GitTagDeleteRemoteOptions): Promise<void> {
    await this.withInteractiveRun(options.signal, (provider, runId) =>
      callGit(
        provider,
        GIT_TAG_DELETE_REMOTE_METHOD,
        AgentGitTagDeleteRemoteParamsSchema.parse({
          cwd: options.cwd,
          remote: options.remote,
          name: options.name,
          runId,
        }),
        INTERACTIVE_CALL_OPTIONS,
      ),
    );
  }

  async tagPush(options: GitTagPushOptions): Promise<void> {
    await this.withInteractiveRun(options.signal, (provider, runId) =>
      callGit(
        provider,
        GIT_TAG_PUSH_METHOD,
        AgentGitTagPushParamsSchema.parse({ cwd: options.cwd, remote: options.remote, runId }),
        INTERACTIVE_CALL_OPTIONS,
      ),
    );
  }

  async remoteAdd(options: GitRemoteAddOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_REMOTE_ADD_METHOD,
      AgentGitRemoteAddParamsSchema.parse({
        cwd: options.cwd,
        name: options.name,
        url: options.url,
      }),
    );
    throwIfAborted(options.signal);
  }

  async remoteRemove(options: GitRemoteRemoveOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_REMOTE_REMOVE_METHOD,
      AgentGitRemoteRemoveParamsSchema.parse({ cwd: options.cwd, name: options.name }),
    );
    throwIfAborted(options.signal);
  }
}
