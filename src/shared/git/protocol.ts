import { z } from "zod";
import {
  IntegerSchema,
  NonnegativeIntegerSchema,
  PositiveIntegerSchema,
} from "../../../packages/remote-protocol/src/validation";
import { FileReadResultSchema } from "../fs/types";
import { AgentGitRunIdSchema, GitEnvSchema } from "./protocol-stash";
import {
  type GitBlobChunk,
  GitBlobChunkSchema,
  type GitBlobComplete,
  GitBlobCompleteSchema,
  GitErrorKindSchema,
  GitIgnoreAppendResultSchema,
  GitOperationStateSchema,
  type GitStatus,
  GitStatusSchema,
} from "./types";
import {
  type CommitDetail,
  CommitDetailSchema,
  type DiffChunk,
  DiffChunkSchema,
  type DiffComplete,
  DiffCompleteSchema,
  GitActionHintSchema,
  GitChangeStatsSchema,
  GitLogScopeSchema,
  type LogChunk,
  LogChunkSchema,
  type LogComplete,
  LogCompleteSchema,
} from "./types-operations";

export const GIT_RUN_METHOD = "git.run";
export const GIT_STREAM_METHOD = "git.stream";
export const GIT_CANCEL_METHOD = "git.cancel";
export const GIT_ASKPASS_RESPOND_METHOD = "git.askpass.respond";
export const GIT_STREAM_CHUNK_EVENT = "git.streamChunk";
export const GIT_ASKPASS_REQUEST_EVENT = "git.askpass.request";
export const GIT_METADATA_METHOD = "git.metadata";
export const GIT_WATCH_METHOD = "git.watch";
export const GIT_UNWATCH_METHOD = "git.unwatch";
export const GIT_CHANGED_EVENT = "git.changed";
export const GIT_ADD_TO_GITIGNORE_METHOD = "git.addToGitignore";
export const GIT_GET_FILE_CONTENT_METHOD = "git.getFileContent";
export const GIT_STATUS_METHOD = "git.status";
export const GIT_LOG_METHOD = "git.log";
export const GIT_LOG_BATCH_EVENT = "git.log.batch";
export const GIT_DIFF_METHOD = "git.diff";
export const GIT_DIFF_CHUNK_EVENT = "git.diff.chunk";
export const GIT_BLOB_METHOD = "git.blob";
export const GIT_BLOB_CHUNK_EVENT = "git.blob.chunk";
export const GIT_COMMIT_DETAIL_METHOD = "git.commitDetail";
export const GIT_CHANGE_STATS_METHOD = "git.changeStats";
export const GIT_STAGE_CONTENT_METHOD = "git.stageContent";

export const AgentGitRunParamsSchema = z.object({
  args: z.array(z.string()).min(1),
  cwd: z.string().optional(),
  env: GitEnvSchema.optional(),
  interactive: z.boolean().optional(),
  stdoutCapBytes: PositiveIntegerSchema.optional(),
  runId: AgentGitRunIdSchema,
});
export type AgentGitRunParams = z.infer<typeof AgentGitRunParamsSchema>;

export const AgentGitRunResultSchema = z.object({
  stdout: z.string(),
  stderr: z.string(),
  code: IntegerSchema,
  errorKind: GitErrorKindSchema.optional(),
  errorHint: GitActionHintSchema.optional(),
  errorMessage: z.string().optional(),
});
export type AgentGitRunResult = z.infer<typeof AgentGitRunResultSchema>;

export const AGENT_REQUEST_FAILED_CODE = "server.request-failed";

export const AgentGitFailureDataSchema = z.object({
  errorKind: GitErrorKindSchema,
  errorHint: GitActionHintSchema.optional(),
});

export const AgentGitStreamParamsSchema = AgentGitRunParamsSchema.omit({
  stdoutCapBytes: true,
  runId: true,
}).extend({
  streamId: z.string().min(1),
  streamStderr: z.boolean().optional(),
});
export type AgentGitStreamParams = z.infer<typeof AgentGitStreamParamsSchema>;

export const AgentGitStreamChunkPayloadSchema = z.object({
  streamId: z.string().min(1),
  chunk: z.string(),
});
export type AgentGitStreamChunkPayload = z.infer<typeof AgentGitStreamChunkPayloadSchema>;

export const AgentGitCancelParamsSchema = z.object({
  streamId: z.string().min(1),
});
export type AgentGitCancelParams = z.infer<typeof AgentGitCancelParamsSchema>;

export const AgentGitAskpassRequestPayloadSchema = z.object({
  requestId: z.string().min(1),
  prompt: z.string(),
  runId: z.string().min(1).optional(),
});
export type AgentGitAskpassRequestPayload = z.infer<typeof AgentGitAskpassRequestPayloadSchema>;

export const AgentGitAskpassRespondParamsSchema = z.object({
  requestId: z.string().min(1),
  secret: z.string(),
  cancelled: z.boolean().optional(),
});
export type AgentGitAskpassRespondParams = z.infer<typeof AgentGitAskpassRespondParamsSchema>;

export const AgentGitMetadataParamsSchema = z.object({
  gitDir: z.string().min(1),
  conflictCount: NonnegativeIntegerSchema.optional(),
});
export type AgentGitMetadataParams = z.infer<typeof AgentGitMetadataParamsSchema>;

export const AgentGitMetadataResultSchema = z.object({
  operationState: GitOperationStateSchema,
  lastFetchedAt: NonnegativeIntegerSchema.nullable(),
});
export type AgentGitMetadataResult = z.infer<typeof AgentGitMetadataResultSchema>;

export const AgentGitWatchParamsSchema = z.object({
  gitDir: z.string().min(1),
});
export type AgentGitWatchParams = z.infer<typeof AgentGitWatchParamsSchema>;

export const AgentGitChangedPayloadSchema = z.object({
  gitDir: z.string().min(1),
});
export type AgentGitChangedPayload = z.infer<typeof AgentGitChangedPayloadSchema>;

export const AgentGitAddToGitignoreParamsSchema = z.object({
  repoRoot: z.string().min(1),
  relPath: z.string().min(1),
});
export type AgentGitAddToGitignoreParams = z.infer<typeof AgentGitAddToGitignoreParamsSchema>;

export const AgentGitAddToGitignoreResultSchema = GitIgnoreAppendResultSchema;

export const AgentGitStageContentParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  relPath: z.string().min(1),
  content: z.string(),
});
export type AgentGitStageContentParams = z.infer<typeof AgentGitStageContentParamsSchema>;

export const AgentGitGetFileContentParamsSchema = z.object({
  ref: z.string().min(1),
  relPath: z.string().min(1),
});
export type AgentGitGetFileContentParams = z.infer<typeof AgentGitGetFileContentParamsSchema>;

export const AgentGitGetFileContentResultSchema = FileReadResultSchema;

export const AgentGitStatusParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  untracked: z.enum(["all", "normal", "no"]).optional(),
  renames: z.boolean().optional(),
  ignored: z.boolean().optional(),
});
export type AgentGitStatusParams = z.infer<typeof AgentGitStatusParamsSchema>;

export const AgentGitStatusResultSchema = GitStatusSchema as z.ZodType<GitStatus>;
export type AgentGitStatusResult = GitStatus;

export const AgentGitLogParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  streamId: z.string().min(1),
  scope: GitLogScopeSchema.optional(),
  ref: z.string().min(1).optional(),
  grep: z.string().optional(),
  skip: NonnegativeIntegerSchema.optional(),
  limit: NonnegativeIntegerSchema.optional(),
  afterSha: z.string().min(1).optional(),
  paths: z.array(z.string().min(1)).optional(),
  source: z.boolean().optional(),
});
export type AgentGitLogParams = z.infer<typeof AgentGitLogParamsSchema>;

export const AgentGitLogBatchPayloadSchema = LogChunkSchema.extend({
  streamId: z.string().min(1),
});
export type AgentGitLogBatchPayload = LogChunk & { readonly streamId: string };

export const AgentGitLogResultSchema = LogCompleteSchema.extend({
  totalScanned: NonnegativeIntegerSchema.optional(),
}) as z.ZodType<LogComplete & { readonly totalScanned?: number }>;
export type AgentGitLogResult = z.infer<typeof AgentGitLogResultSchema>;

export const AgentGitDiffParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  streamId: z.string().min(1),
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
  cached: z.boolean().optional(),
  paths: z.array(z.string().min(1)).optional(),
  context: NonnegativeIntegerSchema.optional(),
  unified: NonnegativeIntegerSchema.optional(),
  maxChunkBytes: PositiveIntegerSchema.optional(),
  maxBytes: NonnegativeIntegerSchema.optional(),
});
export type AgentGitDiffParams = z.infer<typeof AgentGitDiffParamsSchema>;

export const AgentGitDiffChunkPayloadSchema = DiffChunkSchema.extend({
  streamId: z.string().min(1),
});
export type AgentGitDiffChunkPayload = DiffChunk & { readonly streamId: string };

export const AgentGitDiffResultSchema = DiffCompleteSchema as z.ZodType<DiffComplete>;
export type AgentGitDiffResult = DiffComplete;

const AgentGitBlobHeaderProbeSchema = z.object({
  isBinary: z.boolean(),
  encoding: z.enum(["utf8", "utf8-bom", "binary"]),
  probeBytes: NonnegativeIntegerSchema,
  probeBase64: z.string(),
});

export const AgentGitBlobParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  streamId: z.string().min(1),
  ref: z.string().min(1),
  relPath: z.string().min(1),
  maxBytes: NonnegativeIntegerSchema.optional(),
  maxChunkBytes: PositiveIntegerSchema.optional(),
});
export type AgentGitBlobParams = z.infer<typeof AgentGitBlobParamsSchema>;

export const AgentGitBlobChunkPayloadSchema = z.object({
  streamId: z.string().min(1),
  chunk: z.string(),
  headerProbe: AgentGitBlobHeaderProbeSchema.optional(),
});
export type AgentGitBlobChunkPayload = z.infer<typeof AgentGitBlobChunkPayloadSchema>;

export const AgentGitBlobResultSchema = z.object({
  size: NonnegativeIntegerSchema,
  isBinary: z.boolean(),
  encoding: z.enum(["utf8", "utf8-bom", "binary"]),
  mtime: NonnegativeIntegerSchema.nullable(),
  truncated: z.boolean(),
  errorKind: GitErrorKindSchema.optional(),
  errorMessage: z.string().optional(),
});
export type AgentGitBlobResult = z.infer<typeof AgentGitBlobResultSchema>;

export const AgentGitBlobCompleteResultSchema = GitBlobCompleteSchema as z.ZodType<GitBlobComplete>;
export const AgentGitBlobChunkResultSchema = GitBlobChunkSchema as z.ZodType<GitBlobChunk>;

export const AgentGitCommitDetailParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  sha: z.string().min(1),
});
export type AgentGitCommitDetailParams = z.infer<typeof AgentGitCommitDetailParamsSchema>;

export const AgentGitCommitDetailResultSchema = CommitDetailSchema as z.ZodType<CommitDetail>;
export type AgentGitCommitDetailResult = CommitDetail;

export const AgentGitChangeStatsParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  base: z.string().min(1).optional(),
});
export type AgentGitChangeStatsParams = z.infer<typeof AgentGitChangeStatsParamsSchema>;

export const AgentGitChangeStatsResultSchema = GitChangeStatsSchema;

export const GIT_STASH_LIST_METHOD = "git.stash.list";
export const GIT_STASH_APPLY_METHOD = "git.stash.apply";
export const GIT_STASH_DROP_METHOD = "git.stash.drop";
export const GIT_STASH_POP_METHOD = "git.stash.pop";
export const GIT_STASH_SHOW_METHOD = "git.stash.show";
export const GIT_STASH_SHOW_CHUNK_EVENT = "git.stash.show.chunk";
export const GIT_STASH_GROUP_METHOD = "git.stash.group";
