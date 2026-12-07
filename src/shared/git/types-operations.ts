import { z } from "zod";
import { NonnegativeIntegerSchema } from "../../../packages/remote-protocol/src/validation";
import { WorkspaceIdSchema } from "../types/workspace-id";
import { partialWithoutDefaults } from "../validation/partial";

import { GitErrorKindSchema, GitHelperPromptIdSchema, GitHelperWorkspaceIdSchema } from "./types";

export const GitEditorPromptSchema = z.object({
  promptId: GitHelperPromptIdSchema,
  workspaceId: GitHelperWorkspaceIdSchema,
  kind: z.literal("commit-message"),
  filePath: z.string(),
  initialContent: z.string(),
});
export type GitEditorPrompt = z.infer<typeof GitEditorPromptSchema>;

export const GitHelperPromptIdArgsSchema = z.object({
  promptId: GitHelperPromptIdSchema,
});

export const AskpassRespondArgsSchema = GitHelperPromptIdArgsSchema.extend({
  value: z.string(),
});

export const GitEditorSaveArgsSchema = GitHelperPromptIdArgsSchema.extend({
  content: z.string(),
});

export const StashEntrySchema = z.object({
  index: NonnegativeIntegerSchema,
  sha: z.string(),
  message: z.string(),
  branch: z.string().nullable(),
  createdAt: NonnegativeIntegerSchema,
});
export type StashEntry = z.infer<typeof StashEntrySchema>;

export const TagSchema = z.object({
  name: z.string(),
  sha: z.string(),
  message: z.string().nullable(),
  type: z.enum(["annotated", "lightweight"]),
  taggerDate: NonnegativeIntegerSchema.nullable(),
});
export type Tag = z.infer<typeof TagSchema>;

export const RemoteTagSchema = z.object({
  remote: z.string(),
  name: z.string(),
  sha: z.string(),
  scope: z.literal("remote"),
});
export type RemoteTag = z.infer<typeof RemoteTagSchema>;

export const DiffPathShape = {
  relPath: z.string().min(1).optional(),
  oldRelPath: z.string().min(1).optional(),
};

export const DiffSpecSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("wt-vs-index"), ...DiffPathShape }),
  z.object({ kind: z.literal("index-vs-head"), ...DiffPathShape }),
  z.object({ kind: z.literal("wt-vs-head"), ...DiffPathShape }),
  z.object({
    kind: z.literal("ref-vs-ref"),
    leftRef: z.string().min(1),
    rightRef: z.string().min(1),
    ...DiffPathShape,
  }),
]);
export type DiffSpec = z.infer<typeof DiffSpecSchema>;

export const GitLogScopeSchema = z.enum(["ref", "all", "branches"]);
export type GitLogScope = z.infer<typeof GitLogScopeSchema>;

export const LOG_CHUNK_ENTRY_COUNT = 50;

export const GitHistoryScopeSchema = z.enum(["ref", "all"]);
export type GitHistoryScope = z.infer<typeof GitHistoryScopeSchema>;

export const LogEntryRefKindSchema = z.enum(["head", "branch", "remote", "tag"]);
export type LogEntryRefKind = z.infer<typeof LogEntryRefKindSchema>;

export const LogEntryRefSchema = z.object({
  name: z.string(),
  kind: LogEntryRefKindSchema,
  isHead: z.boolean(),
});
export type LogEntryRef = z.infer<typeof LogEntryRefSchema>;

export interface LogEntry {
  sha: string;
  shortSha?: string;
  parents: string[];
  authorName: string;
  authorEmail?: string;
  authoredAt: string;
  subject: string;
  body?: string;
  refs?: LogEntryRef[];
}

export const LogEntrySchema: z.ZodType<LogEntry> = z.object({
  sha: z.string(),
  shortSha: z.string().optional(),
  parents: z.array(z.string()),
  authorName: z.string(),
  authorEmail: z.string().optional(),
  authoredAt: z.string(),
  subject: z.string(),
  body: z.string().optional(),
  refs: z.array(LogEntryRefSchema).prefault([]),
});

export const LogChunkSchema = z.object({
  entries: z.array(LogEntrySchema),
});
export type LogChunk = z.infer<typeof LogChunkSchema>;

export const LogCompleteSchema = z.object({
  count: NonnegativeIntegerSchema,
  hasMore: z.boolean().optional(),
});
export type LogComplete = z.infer<typeof LogCompleteSchema>;

export const CommitFileChangeSchema = z.object({
  path: z.string(),
  status: z.string(),
  oldPath: z.string().optional(),
});
export type CommitFileChange = z.infer<typeof CommitFileChangeSchema>;

export const CommitDetailSchema = z.object({
  sha: z.string(),
  parents: z.array(z.string()),
  subject: z.string(),
  author: z.string(),
  authorEmail: z.string(),
  committerTs: z.string(),
  message: z.string(),
  body: z.string(),
  files: z.array(CommitFileChangeSchema),
});
export type CommitDetail = z.infer<typeof CommitDetailSchema>;

export const FileLineStatsSchema = z.object({
  path: z.string(),
  added: NonnegativeIntegerSchema,
  deleted: NonnegativeIntegerSchema,
  binary: z.boolean().optional(),
});
export type FileLineStats = z.infer<typeof FileLineStatsSchema>;

export const GitChangeStatsSchema = z.object({
  files: z.array(FileLineStatsSchema),
  ahead: NonnegativeIntegerSchema.optional(),
  behind: NonnegativeIntegerSchema.optional(),
});
export type GitChangeStats = z.infer<typeof GitChangeStatsSchema>;

export const CommitSearchResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("sha"),
    detail: CommitDetailSchema,
  }),
  z.object({
    kind: z.literal("grep"),
    entries: z.array(LogEntrySchema),
  }),
]);
export type CommitSearchResult = z.infer<typeof CommitSearchResultSchema>;

export const DiffChunkSchema = z.object({
  text: z.string(),
});
export type DiffChunk = z.infer<typeof DiffChunkSchema>;

export const DiffCompleteSchema = z.object({
  bytes: NonnegativeIntegerSchema,
  truncated: z.boolean(),
});
export type DiffComplete = z.infer<typeof DiffCompleteSchema>;

export const GitActionHintSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("publish-branch"),
    branch: z.string(),
    suggestedRemote: z.string().optional(),
  }),
  z.object({
    kind: z.literal("remote-track-available"),
    remoteRef: z.string(),
  }),
  z.object({ kind: z.literal("make-initial-commit") }),
  z.object({ kind: z.literal("add-remote") }),
  z.object({ kind: z.literal("stash-empty") }),
  z.object({
    kind: z.literal("ambiguous-remote"),
    candidates: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("force-delete-available"),
    branch: z.string().optional(),
  }),
  z.object({ kind: z.literal("pull-then-retry") }),
  z.object({ kind: z.literal("fetch-then-force") }),
  z.object({ kind: z.literal("allow-unrelated-histories") }),
  z.object({ kind: z.literal("allow-empty") }),
]);
export type GitActionHint = z.infer<typeof GitActionHintSchema>;

export const ClassifiedErrorSchema = z.object({
  kind: GitErrorKindSchema,
  message: z.string(),
  hint: GitActionHintSchema.optional(),
  argv: z.array(z.string()).optional(),
});
export type ClassifiedError = z.infer<typeof ClassifiedErrorSchema>;

export const GitExpandedGroupKeySchema = z.enum(["merge", "staged", "working", "untracked"]);
export type GitExpandedGroupKey = z.infer<typeof GitExpandedGroupKeySchema>;

export const GitExpandedGroupsSchema = z.object({
  merge: z.boolean(),
  staged: z.boolean(),
  working: z.boolean(),
  untracked: z.boolean(),
});
export type GitExpandedGroups = z.infer<typeof GitExpandedGroupsSchema>;

export const DEFAULT_GIT_EXPANDED_GROUPS: GitExpandedGroups = {
  merge: true,
  staged: true,
  working: true,
  untracked: true,
};

export const GitExpandedTreeNodesSchema = z.object({
  merge: z.array(z.string()),
  staged: z.array(z.string()),
  working: z.array(z.string()),
  untracked: z.array(z.string()),
});
export type GitExpandedTreeNodes = z.infer<typeof GitExpandedTreeNodesSchema>;

export const DEFAULT_GIT_EXPANDED_TREE_NODES: GitExpandedTreeNodes = {
  merge: [],
  staged: [],
  working: [],
  untracked: [],
};

export const GitCommitOptionsSchema = z.object({
  sign: z.boolean().default(false),
  signoff: z.boolean().default(false),
  noVerify: z.boolean().default(false),
});
export type GitCommitOptions = z.infer<typeof GitCommitOptionsSchema>;

export const DEFAULT_GIT_COMMIT_OPTIONS: GitCommitOptions = {
  sign: false,
  signoff: false,
  noVerify: false,
};

export const DEFAULT_GIT_AUTOFETCH_INTERVAL_MIN = 1;

export const GitAutofetchIntervalMinValueSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(3),
]);

export function migrateGitAutofetchIntervalMinInput(value: unknown): unknown {
  if (value === undefined) return value;
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : Number.NaN;
  if (numeric === 0) return 0;
  if (numeric === 1 || numeric === 3) return numeric;
  if (numeric === 5 || numeric === 15) {
    return DEFAULT_GIT_AUTOFETCH_INTERVAL_MIN;
  }
  return value;
}

export const GitAutofetchIntervalMinSchema = z.preprocess(
  migrateGitAutofetchIntervalMinInput,
  GitAutofetchIntervalMinValueSchema,
);
export type GitAutofetchIntervalMin = z.infer<typeof GitAutofetchIntervalMinSchema>;

export function normalizeGitAutofetchIntervalMin(value: unknown): GitAutofetchIntervalMin {
  const parsed = GitAutofetchIntervalMinSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_GIT_AUTOFETCH_INTERVAL_MIN;
}

export const GitAutofetchErrorSchema = z.object({
  kind: z.string().min(1),
  message: z.string(),
  sticky: z.boolean(),
});
export type GitAutofetchError = z.infer<typeof GitAutofetchErrorSchema>;

export const GitAutofetchStateChangedSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  fetching: z.boolean(),
  paused: z.boolean(),
  consecutiveFailures: NonnegativeIntegerSchema,
  lastError: GitAutofetchErrorSchema.nullable(),
  showPausedBanner: z.boolean().default(false),
});
export type GitAutofetchStateChanged = z.infer<typeof GitAutofetchStateChangedSchema>;

export const GitPanelSegmentSchema = z.enum(["changes", "history"]);
export type GitPanelSegment = z.infer<typeof GitPanelSegmentSchema>;

export const GitPanelStateSchema = z.object({
  commitDraft: z.string(),
  expandedGroups: GitExpandedGroupsSchema,
  expandedTreeNodes: GitExpandedTreeNodesSchema,
  commitOptions: GitCommitOptionsSchema.prefault(DEFAULT_GIT_COMMIT_OPTIONS),
  autofetchIntervalMin: GitAutofetchIntervalMinSchema.prefault(DEFAULT_GIT_AUTOFETCH_INTERVAL_MIN),
  autofetchManualPaused: z.boolean().default(false),
  protectedBranches: z.array(z.string()).prefault([]),
  panelSegment: GitPanelSegmentSchema.default("changes"),
  historyRef: z.string().default("HEAD"),
  historyScope: GitHistoryScopeSchema.default("ref"),
});
export type GitPanelState = z.infer<typeof GitPanelStateSchema>;

export const GitPanelStateUpdateSchema = partialWithoutDefaults(GitPanelStateSchema);
export type GitPanelStateUpdate = z.infer<typeof GitPanelStateUpdateSchema>;

export const DEFAULT_GIT_PANEL_STATE: GitPanelState = {
  commitDraft: "",
  expandedGroups: { ...DEFAULT_GIT_EXPANDED_GROUPS },
  expandedTreeNodes: { ...DEFAULT_GIT_EXPANDED_TREE_NODES },
  commitOptions: { ...DEFAULT_GIT_COMMIT_OPTIONS },
  autofetchIntervalMin: DEFAULT_GIT_AUTOFETCH_INTERVAL_MIN,
  autofetchManualPaused: false,
  protectedBranches: [],
  panelSegment: "changes",
  historyRef: "HEAD",
  historyScope: "ref",
};
