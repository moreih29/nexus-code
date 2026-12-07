import { z } from "zod";
import {
  NonnegativeIntegerSchema,
  PositiveIntegerSchema,
} from "../../../packages/remote-protocol/src/validation";
import {
  GitCherryPickResultSchema,
  GitContinueOpResultSchema,
  GitErrorKindSchema,
  GitMarkResolvedResultSchema,
  GitMergeModeSchema,
  GitMergeResultSchema,
  GitRebaseResultSchema,
  type RepoInfo,
  RepoInfoSchema,
} from "./types";
import {
  type DiffChunk,
  DiffChunkSchema,
  type DiffComplete,
  DiffCompleteSchema,
  GitActionHintSchema,
  type RemoteTag,
  RemoteTagSchema,
  type StashEntry,
  StashEntrySchema,
  type Tag,
  TagSchema,
} from "./types-operations";

export const GitEnvSchema = z.record(z.string(), z.string());

export const AgentGitRunIdSchema = z.string().min(1).optional();

export const AgentGitStashListParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
});
export type AgentGitStashListParams = z.infer<typeof AgentGitStashListParamsSchema>;

export const AgentGitStashListResultSchema = z.array(StashEntrySchema as z.ZodType<StashEntry>);
export type AgentGitStashListResult = StashEntry[];

export const AgentGitStashApplyParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  index: NonnegativeIntegerSchema,
});
export type AgentGitStashApplyParams = z.infer<typeof AgentGitStashApplyParamsSchema>;

export const AgentGitStashApplyResultSchema = z.object({
  errorKind: GitErrorKindSchema.optional(),
  errorMessage: z.string().optional(),
});
export type AgentGitStashApplyResult = z.infer<typeof AgentGitStashApplyResultSchema>;

export const AgentGitStashDropParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  index: NonnegativeIntegerSchema,
});
export type AgentGitStashDropParams = z.infer<typeof AgentGitStashDropParamsSchema>;

export const AgentGitStashPopParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
});
export type AgentGitStashPopParams = z.infer<typeof AgentGitStashPopParamsSchema>;

export const AgentGitStashShowParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  streamId: z.string().min(1),
  index: NonnegativeIntegerSchema,
  maxChunkBytes: PositiveIntegerSchema.optional(),
});
export type AgentGitStashShowParams = z.infer<typeof AgentGitStashShowParamsSchema>;

export const AgentGitStashShowChunkPayloadSchema = DiffChunkSchema.extend({
  streamId: z.string().min(1),
});
export type AgentGitStashShowChunkPayload = DiffChunk & { readonly streamId: string };

export const AgentGitStashShowResultSchema = DiffCompleteSchema as z.ZodType<DiffComplete>;
export type AgentGitStashShowResult = DiffComplete;

export const AgentGitStashGroupParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  message: z.string().optional(),
  paths: z.array(z.string().min(1)).min(1),
});
export type AgentGitStashGroupParams = z.infer<typeof AgentGitStashGroupParamsSchema>;

export const GIT_TAG_LIST_METHOD = "git.tag.list";
export const GIT_TAG_LIST_REMOTE_METHOD = "git.tag.listRemote";
export const GIT_TAG_CREATE_METHOD = "git.tag.create";
export const GIT_TAG_DELETE_METHOD = "git.tag.delete";
export const GIT_TAG_DELETE_REMOTE_METHOD = "git.tag.deleteRemote";
export const GIT_TAG_PUSH_METHOD = "git.tag.push";

export const AgentGitTagListParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
});
export type AgentGitTagListParams = z.infer<typeof AgentGitTagListParamsSchema>;

export const AgentGitTagListResultSchema = z.array(TagSchema as z.ZodType<Tag>);
export type AgentGitTagListResult = Tag[];

export const AgentGitTagListRemoteParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  remote: z.string().min(1),
  runId: AgentGitRunIdSchema,
});
export type AgentGitTagListRemoteParams = z.infer<typeof AgentGitTagListRemoteParamsSchema>;

export const AgentGitTagListRemoteResultSchema = z.array(RemoteTagSchema as z.ZodType<RemoteTag>);
export type AgentGitTagListRemoteResult = RemoteTag[];

export const AgentGitTagCreateParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  name: z.string().min(1),
  ref: z.string().min(1).optional(),
  message: z.string().optional(),
});
export type AgentGitTagCreateParams = z.infer<typeof AgentGitTagCreateParamsSchema>;

export const AgentGitTagDeleteParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  name: z.string().min(1),
});
export type AgentGitTagDeleteParams = z.infer<typeof AgentGitTagDeleteParamsSchema>;

export const AgentGitTagDeleteRemoteParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  remote: z.string().min(1),
  name: z.string().min(1),
  runId: AgentGitRunIdSchema,
});
export type AgentGitTagDeleteRemoteParams = z.infer<typeof AgentGitTagDeleteRemoteParamsSchema>;

export const AgentGitTagPushParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  remote: z.string().min(1).optional(),
  runId: AgentGitRunIdSchema,
});
export type AgentGitTagPushParams = z.infer<typeof AgentGitTagPushParamsSchema>;

export const GIT_REMOTE_ADD_METHOD = "git.remote.add";
export const GIT_REMOTE_REMOVE_METHOD = "git.remote.remove";

export const AgentGitRemoteAddParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  name: z.string().min(1),
  url: z.string().min(1),
});
export type AgentGitRemoteAddParams = z.infer<typeof AgentGitRemoteAddParamsSchema>;

export const AgentGitRemoteRemoveParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  name: z.string().min(1),
});
export type AgentGitRemoteRemoveParams = z.infer<typeof AgentGitRemoteRemoveParamsSchema>;

export const GIT_WORKFLOW_MERGE_METHOD = "git.workflow.merge";
export const GIT_WORKFLOW_REBASE_METHOD = "git.workflow.rebase";
export const GIT_WORKFLOW_CHERRY_PICK_METHOD = "git.workflow.cherryPick";
export const GIT_WORKFLOW_ABORT_METHOD = "git.workflow.abort";
export const GIT_WORKFLOW_CONTINUE_METHOD = "git.workflow.continue";
export const GIT_CONFLICT_MARK_RESOLVED_METHOD = "git.conflict.markResolved";

export const AgentGitWorkflowMergeParamsSchema = z.object({
  cwd: z.string().min(1),
  branch: z.string().min(1),
  mode: GitMergeModeSchema.optional(),
});
export type AgentGitWorkflowMergeParams = z.infer<typeof AgentGitWorkflowMergeParamsSchema>;

export const AgentGitWorkflowMergeResultSchema = GitMergeResultSchema;
export type AgentGitWorkflowMergeResult = z.infer<typeof AgentGitWorkflowMergeResultSchema>;

export const AgentGitWorkflowRebaseParamsSchema = z.object({
  cwd: z.string().min(1),
  onto: z.string().min(1),
});
export type AgentGitWorkflowRebaseParams = z.infer<typeof AgentGitWorkflowRebaseParamsSchema>;

export const AgentGitWorkflowRebaseResultSchema = GitRebaseResultSchema;
export type AgentGitWorkflowRebaseResult = z.infer<typeof AgentGitWorkflowRebaseResultSchema>;

export const AgentGitWorkflowCherryPickParamsSchema = z.object({
  cwd: z.string().min(1),
  sha: z.string().min(1),
});
export type AgentGitWorkflowCherryPickParams = z.infer<
  typeof AgentGitWorkflowCherryPickParamsSchema
>;

export const AgentGitWorkflowCherryPickResultSchema = GitCherryPickResultSchema;
export type AgentGitWorkflowCherryPickResult = z.infer<
  typeof AgentGitWorkflowCherryPickResultSchema
>;

export const AgentGitWorkflowAbortParamsSchema = z.object({
  cwd: z.string().min(1),
});
export type AgentGitWorkflowAbortParams = z.infer<typeof AgentGitWorkflowAbortParamsSchema>;

export const AgentGitWorkflowContinueParamsSchema = z.object({
  cwd: z.string().min(1),
});
export type AgentGitWorkflowContinueParams = z.infer<typeof AgentGitWorkflowContinueParamsSchema>;

export const AgentGitWorkflowContinueResultSchema = GitContinueOpResultSchema;
export type AgentGitWorkflowContinueResult = z.infer<typeof AgentGitWorkflowContinueResultSchema>;

export const AgentGitConflictMarkResolvedParamsSchema = z.object({
  cwd: z.string().min(1),
  relPaths: z.array(z.string().min(1)).min(1),
});
export type AgentGitConflictMarkResolvedParams = z.infer<
  typeof AgentGitConflictMarkResolvedParamsSchema
>;

export const AgentGitConflictMarkResolvedResultSchema = GitMarkResolvedResultSchema;
export type AgentGitConflictMarkResolvedResult = z.infer<
  typeof AgentGitConflictMarkResolvedResultSchema
>;

export const GIT_BRANCH_CREATE_METHOD = "git.branch.create";
export const GIT_BRANCH_DELETE_METHOD = "git.branch.delete";
export const GIT_BRANCH_DELETE_REMOTE_METHOD = "git.branch.deleteRemote";
export const GIT_BRANCH_RENAME_METHOD = "git.branch.rename";
export const GIT_BRANCH_SET_UPSTREAM_METHOD = "git.branch.setUpstream";
export const GIT_BRANCH_FAST_FORWARD_METHOD = "git.branch.fastForward";

export const AgentGitBranchCreateParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  name: z.string().min(1),
  checkout: z.boolean().optional(),
  startRef: z.string().min(1).optional(),
});
export type AgentGitBranchCreateParams = z.infer<typeof AgentGitBranchCreateParamsSchema>;

export const AgentGitBranchDeleteParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  name: z.string().min(1),
  force: z.boolean().optional(),
});
export type AgentGitBranchDeleteParams = z.infer<typeof AgentGitBranchDeleteParamsSchema>;

export const AgentGitBranchDeleteResultSchema = z.object({
  errorKind: GitErrorKindSchema.optional(),
  errorMessage: z.string().optional(),
  errorHint: GitActionHintSchema.optional(),
});
export type AgentGitBranchDeleteResult = z.infer<typeof AgentGitBranchDeleteResultSchema>;

export const AgentGitBranchDeleteRemoteParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  remote: z.string().min(1),
  name: z.string().min(1),
  runId: AgentGitRunIdSchema,
});
export type AgentGitBranchDeleteRemoteParams = z.infer<
  typeof AgentGitBranchDeleteRemoteParamsSchema
>;

export const AgentGitBranchRenameParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  from: z.string().min(1),
  to: z.string().min(1),
});
export type AgentGitBranchRenameParams = z.infer<typeof AgentGitBranchRenameParamsSchema>;

export const AgentGitBranchSetUpstreamParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  branch: z.string().min(1),
  upstream: z.string().min(1).nullable(),
});
export type AgentGitBranchSetUpstreamParams = z.infer<typeof AgentGitBranchSetUpstreamParamsSchema>;

export const AgentGitBranchFastForwardParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  branch: z.string().min(1),
  remote: z.string().min(1),
  remoteRef: z.string().min(1),
  runId: AgentGitRunIdSchema,
});
export type AgentGitBranchFastForwardParams = z.infer<typeof AgentGitBranchFastForwardParamsSchema>;

export const AgentGitBranchFastForwardResultSchema = z.object({
  advanced: z.boolean(),
  fromSha: z.string(),
  toSha: z.string(),
});
export type AgentGitBranchFastForwardResult = z.infer<typeof AgentGitBranchFastForwardResultSchema>;

export const GIT_PULL_METHOD = "git.pull";
export const GIT_PUSH_METHOD = "git.push";

export const AgentGitPullParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  runId: AgentGitRunIdSchema,
});
export type AgentGitPullParams = z.infer<typeof AgentGitPullParamsSchema>;

export const AgentGitPullResultSchema = z.object({
  alreadyUpToDate: z.boolean(),
  fastForward: z.boolean().optional(),
  filesChanged: NonnegativeIntegerSchema.optional(),
  insertions: NonnegativeIntegerSchema.optional(),
  deletions: NonnegativeIntegerSchema.optional(),
  summary: z.string().optional(),
});
export type AgentGitPullResult = z.infer<typeof AgentGitPullResultSchema>;

export const AgentGitPushParamsSchema = z.object({
  cwd: z.string().min(1).optional(),
  force: z.boolean().optional(),
  publish: z.boolean().optional(),
  args: z.array(z.string()).optional(),
  runId: AgentGitRunIdSchema,
});
export type AgentGitPushParams = z.infer<typeof AgentGitPushParamsSchema>;

export const AgentGitPushResultSchema = z.object({
  pushed: z.boolean(),
  remote: z.string().optional(),
  branch: z.string().optional(),
  commitsPushed: NonnegativeIntegerSchema.optional(),
  summary: z.string().optional(),
});
export type AgentGitPushResult = z.infer<typeof AgentGitPushResultSchema>;

export const GIT_INFO_METHOD = "git.info";
export const GIT_DETECT_METHOD = "git.detect";

export const AgentGitInfoResultSchema = z
  .object({
    binaryPath: z.string().min(1),
    binaryVersion: z.string(),
  })
  .nullable();
export type AgentGitInfoResult = z.infer<typeof AgentGitInfoResultSchema>;

export const AgentGitDetectParamsSchema = z.object({
  cwd: z.string().min(1),
});
export type AgentGitDetectParams = z.infer<typeof AgentGitDetectParamsSchema>;

export const AgentGitDetectResultSchema = RepoInfoSchema as z.ZodType<RepoInfo>;
export type AgentGitDetectResult = RepoInfo;
