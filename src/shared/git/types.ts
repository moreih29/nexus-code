import { z } from "zod";
import { NonnegativeIntegerSchema } from "../../../packages/remote-protocol/src/validation";
import { WorkspaceIdSchema } from "../types/workspace-id";

export const GIT_ERROR_KINDS = [
  "auth",
  "auth-required",
  "conflict",
  "not-repo",
  "missing",
  "output-too-large",
  "git-missing",
  "no-head",
  "no-upstream",
  "no-remote",
  "no-such-ref",
  "empty-stash",
  "dirty-tree",
  "lock-busy",
  "local-changes-overwritten",
  "nothing-to-commit",
  "no-parent",
  "signing-failed",
  "binary-too-large",
  "file-not-in-head",
  "path-not-in-repo",
  "gitignore-write-failed",
  "stash-conflict",
  "stash-not-found",
  "commit-aborted",
  "branch-not-fully-merged",
  "branch-checked-out",
  "branch-name-invalid",
  "branch-exists",
  "remote-exists",
  "remote-name-invalid",
  "remote-url-invalid",
  "remote-not-found",
  "tag-exists",
  "tag-not-found",
  "tag-name-invalid",
  "ref-not-found",
  "upstream-invalid",
  "merge-already-in-progress",
  "rebase-already-in-progress",
  "cherry-pick-already-in-progress",
  "no-operation-in-progress",
  "unresolved-conflicts",
  "unrelated-histories",
  "no-merge-base",
  "empty-commit",
  "path-not-conflicted",
  "non-fast-forward",
  "protected-branch",
  "pre-receive-hook-rejected",
  "push-rejected",
  "force-push-rejected",
  "no-local-changes",
  "branch-not-merged",
  "unknown",
] as const;

export const GitErrorKindSchema = z.enum(GIT_ERROR_KINDS);
export type GitErrorKind = z.infer<typeof GitErrorKindSchema>;

export const RepoInfoSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("detecting") }),
  z.object({ kind: z.literal("non-repo") }),
  z.object({ kind: z.literal("git-missing") }),
  z.object({
    kind: z.literal("repo"),
    gitDir: z.string(),
    topLevel: z.string(),
  }),
]);
export type RepoInfo = z.infer<typeof RepoInfoSchema>;

export const GitStatusEntrySchema = z.object({
  relPath: z.string(),
  oldRelPath: z.string().optional(),
  xy: z.string().length(2),
  conflictType: z
    .enum([
      "both-deleted",
      "added-by-us",
      "deleted-by-them",
      "added-by-them",
      "deleted-by-us",
      "both-added",
      "both-modified",
    ])
    .nullable()
    .default(null),
});
export type GitStatusEntry = z.infer<typeof GitStatusEntrySchema>;
export type GitConflictType = GitStatusEntry["conflictType"];

export const GitStatusGroupsSchema = z.object({
  merge: z.array(GitStatusEntrySchema),
  staged: z.array(GitStatusEntrySchema),
  working: z.array(GitStatusEntrySchema),
  untracked: z.array(GitStatusEntrySchema),
});
export type GitStatusGroups = z.infer<typeof GitStatusGroupsSchema>;

export const BranchInfoSchema = z.object({
  current: z.string(),
  upstream: z.string().nullable().default(null),
  ahead: NonnegativeIntegerSchema.default(0),
  behind: NonnegativeIntegerSchema.default(0),
  isUnborn: z.boolean(),
});
export type BranchInfo = z.infer<typeof BranchInfoSchema>;

export const RepoCapabilitiesSchema = z.object({
  hasHEAD: z.boolean(),
  remotes: z.array(z.string()),
  stashCount: NonnegativeIntegerSchema,
  tagCount: NonnegativeIntegerSchema.default(0),
});
export type RepoCapabilities = z.infer<typeof RepoCapabilitiesSchema>;

export const DEFAULT_REPO_CAPABILITIES: RepoCapabilities = {
  hasHEAD: false,
  remotes: [],
  stashCount: 0,
  tagCount: 0,
};

export const GitOperationStateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("merge"),
    headRef: z.string().nullable(),
    mergeRef: z.string().nullable(),
    mergeLabel: z.string().optional(),
    conflictCount: NonnegativeIntegerSchema,
  }),
  z.object({
    kind: z.literal("rebase"),
    variant: z.enum(["interactive", "apply", "merge"]),
    headRef: z.string().nullable(),
    ontoRef: z.string().nullable(),
    ontoLabel: z.string().optional(),
    doneCount: NonnegativeIntegerSchema,
    totalCount: NonnegativeIntegerSchema,
    conflictCount: NonnegativeIntegerSchema,
    currentCommitSubject: z.string().optional(),
  }),
  z.object({
    kind: z.literal("cherry-pick"),
    sourceSha: z.string().nullable(),
    sourceSubject: z.string().optional(),
    conflictCount: NonnegativeIntegerSchema,
  }),
  z.object({
    kind: z.literal("revert"),
    sourceSha: z.string().nullable(),
    sourceSubject: z.string().optional(),
    conflictCount: NonnegativeIntegerSchema,
  }),
]);
export type GitOperationState = z.infer<typeof GitOperationStateSchema>;

export const DEFAULT_GIT_OPERATION_STATE: GitOperationState = { kind: "none" };

export const GitStatusSchema = GitStatusGroupsSchema.extend({
  branch: BranchInfoSchema.nullable(),
  capabilities: RepoCapabilitiesSchema,
  operationState: GitOperationStateSchema.prefault(DEFAULT_GIT_OPERATION_STATE),
  lastFetchedAt: NonnegativeIntegerSchema.nullable().default(null),
});
export type GitStatus = z.infer<typeof GitStatusSchema>;

export const BranchListSchema = z.object({
  current: BranchInfoSchema.nullable(),
  local: z.array(z.string()),
  remote: z.array(z.string()),
});
export type BranchList = z.infer<typeof BranchListSchema>;

export const CommitResultSchema = z.object({
  sha: z.string(),
});
export type CommitResult = z.infer<typeof CommitResultSchema>;

export const PullResultSchema = z.object({
  alreadyUpToDate: z.boolean(),
  fastForward: z.boolean().optional(),
  filesChanged: NonnegativeIntegerSchema.optional(),
  insertions: NonnegativeIntegerSchema.optional(),
  deletions: NonnegativeIntegerSchema.optional(),
  summary: z.string().optional(),
});
export type PullResult = z.infer<typeof PullResultSchema>;

export const GitFetchAllResultSchema = z.object({
  fetched: z.boolean(),
  lastFetchedAt: NonnegativeIntegerSchema.nullable(),
});
export type GitFetchAllResult = z.infer<typeof GitFetchAllResultSchema>;

export const PushResultSchema = z.object({
  pushed: z.boolean(),
  remote: z.string().optional(),
  branch: z.string().optional(),
  commitsPushed: NonnegativeIntegerSchema.optional(),
  summary: z.string().optional(),
});
export type PushResult = z.infer<typeof PushResultSchema>;

export const GitFastForwardResultSchema = z.object({
  advanced: z.boolean(),
  fromSha: z.string(),
  toSha: z.string(),
});
export type GitFastForwardResult = z.infer<typeof GitFastForwardResultSchema>;

export const GitMergeModeSchema = z.enum(["default", "no-ff", "squash"]);
export type GitMergeMode = z.infer<typeof GitMergeModeSchema>;

export const GitMergeResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("clean") }),
  z.object({
    result: z.literal("conflicts"),
    conflictCount: NonnegativeIntegerSchema,
  }),
]);
export type GitMergeResult = z.infer<typeof GitMergeResultSchema>;

export const GitRebaseResultSchema = z.discriminatedUnion("result", [
  z.object({
    result: z.literal("clean"),
    conflictCount: NonnegativeIntegerSchema,
    doneCount: NonnegativeIntegerSchema,
    totalCount: NonnegativeIntegerSchema,
  }),
  z.object({
    result: z.literal("conflicts"),
    conflictCount: NonnegativeIntegerSchema,
    doneCount: NonnegativeIntegerSchema,
    totalCount: NonnegativeIntegerSchema,
  }),
]);
export type GitRebaseResult = z.infer<typeof GitRebaseResultSchema>;

export const GitCherryPickResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("clean") }),
  z.object({
    result: z.literal("conflicts"),
    conflictCount: NonnegativeIntegerSchema,
  }),
]);
export type GitCherryPickResult = z.infer<typeof GitCherryPickResultSchema>;

export const GitContinueOpResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("completed") }),
  z.object({
    result: z.literal("clean"),
    conflictCount: NonnegativeIntegerSchema,
  }),
  z.object({
    result: z.literal("conflicts"),
    conflictCount: NonnegativeIntegerSchema,
  }),
]);
export type GitContinueOpResult = z.infer<typeof GitContinueOpResultSchema>;

export const GitMarkResolvedResultSchema = z.object({
  remainingConflicts: NonnegativeIntegerSchema,
});
export type GitMarkResolvedResult = z.infer<typeof GitMarkResolvedResultSchema>;

export const GitSyncErrorSchema = z.object({
  kind: z.string().min(1),
  message: z.string(),
  details: z.string().optional(),
});
export type GitSyncError = z.infer<typeof GitSyncErrorSchema>;

export const GitSyncResultSchema = z.object({
  pulled: z.enum(["ok", "cancelled", "error"]),
  pushed: z.enum(["ok", "skipped", "error"]),
  pullError: GitSyncErrorSchema.optional(),
});
export type GitSyncResult = z.infer<typeof GitSyncResultSchema>;

export const GitOpenFileAtHeadResultSchema = z.object({
  content: z.string(),
  encoding: z.enum(["utf8", "utf8-bom"]),
  sizeBytes: NonnegativeIntegerSchema,
});
export type GitOpenFileAtHeadResult = z.infer<typeof GitOpenFileAtHeadResultSchema>;

const Uint8ArrayChunkSchema = z.custom<Uint8Array<ArrayBufferLike>>(
  (value) => value instanceof Uint8Array,
);

export const GitBlobChunkSchema = z.object({
  chunk: Uint8ArrayChunkSchema,
});
export type GitBlobChunk = z.infer<typeof GitBlobChunkSchema>;

export const GitBlobCompleteSchema = z.object({
  bytes: NonnegativeIntegerSchema,
});
export type GitBlobComplete = z.infer<typeof GitBlobCompleteSchema>;

export const GitIgnoreAppendResultSchema = z.object({
  added: z.boolean(),
  alreadyIgnored: z.boolean(),
});
export type GitIgnoreAppendResult = z.infer<typeof GitIgnoreAppendResultSchema>;

export const GitHelperPromptIdSchema = z.string().min(1);
export type GitHelperPromptId = z.infer<typeof GitHelperPromptIdSchema>;

export const GitHelperWorkspaceIdSchema = WorkspaceIdSchema.optional();

export const AskpassPromptSchema = z.object({
  promptId: GitHelperPromptIdSchema,
  workspaceId: GitHelperWorkspaceIdSchema,
  prompt: z.string(),
  field: z.enum(["username", "password", "passphrase", "text"]),
  service: z.string().optional(),
});
export type AskpassPrompt = z.infer<typeof AskpassPromptSchema>;
