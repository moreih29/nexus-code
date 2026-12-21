import { z } from "zod";
import { RPC_METHODS } from "../../../packages/remote-protocol/src/rpc";
import {
  IntegerSchema,
  NonnegativeIntegerSchema,
  NonnegativeNumberSchema,
  NumberSchema,
  PositiveIntegerSchema,
} from "../../../packages/remote-protocol/src/validation";
import { PRINT_RUN_READER_TAB_ID } from "../chat/print-run-reader";
import { DirEntrySchema } from "../fs/types";
import { GitMergeModeSchema } from "../git/types";
import { GitExpandedGroupKeySchema, GitPanelStateUpdateSchema } from "../git/types-operations";
import {
  ApplyWorkspaceEditParamsSchema,
  ApplyWorkspaceEditResultSchema,
  DiagnosticSchema,
  TextDocumentContentChangeEventSchema,
  TextDocumentIdentifierSchema,
  TextDocumentItemSchema,
} from "../lsp";
import { SshErrorCodeSchema } from "../ssh/errors";
import { WorkspaceLocationSchema } from "../types/workspace";
import { WorkspaceColorSchema } from "../types/workspace-color";
import { WorkspaceIdSchema as WorkspaceIdPrimitive, workspaceScoped } from "../types/workspace-id";

export const WorkspaceCreateLegacyArgsSchema = z.object({
  rootPath: z.string(),
  name: z.string().optional(),
});

export const WorkspaceCreateLocationArgsSchema = z.object({
  location: WorkspaceLocationSchema,
  name: z.string().optional(),
  sshBrowseSessionId: z.guid().optional(),
});

export const WorkspaceCreateArgsSchema = z.union([
  WorkspaceCreateLocationArgsSchema,
  WorkspaceCreateLegacyArgsSchema,
]);

export const WorkspaceUpdateArgsSchema = z.object({
  id: z.guid(),
  name: z.string().optional(),
  color: WorkspaceColorSchema.optional(),
  pinned: z.boolean().optional(),
});

export const WorkspaceIdSchema = z.object({ id: WorkspaceIdPrimitive });
export const PtyWorkspaceTabSchema = z.object({
  workspaceId: WorkspaceIdPrimitive,
  tabId: z.guid(),
});
export const ChatTabOrReaderSchema = z.object({
  workspaceId: WorkspaceIdPrimitive,
  tabId: z.union([z.guid(), z.string().regex(PRINT_RUN_READER_TAB_ID)]),
});

export const FsMutationRelPathSchema = z
  .string()
  .min(1)
  .refine(
    (path) => !path.startsWith("/") && !path.startsWith("\\\\") && !/^[A-Za-z]:[\\/]/.test(path),
    "path must be workspace-relative",
  );

export const WorkspaceTestSshArgsSchema = z.object({
  host: z.string().min(1),
  user: z.string().min(1).optional(),
  port: PositiveIntegerSchema.check(z.lte(65_535)).optional(),
  identityFile: z.string().min(1).optional(),
  authMode: z.enum(["interactive", "key-only"]).default("interactive"),
  remotePath: z.string().min(1),
});

export const WorkspaceReorderArgsSchema = z
  .object({
    id: z.guid(),
    beforeId: z.guid().optional(),
    afterId: z.guid().optional(),
    targetGroup: z.enum(["pinned", "unpinned"]),
  })
  .refine((data) => !(data.beforeId && data.afterId), {
    error: "beforeId and afterId are mutually exclusive",
  });

export const WorkspaceReorderedEventSchema = z.object({
  orders: z.array(
    z.object({
      id: z.guid(),
      sortOrder: IntegerSchema,
      pinnedSortOrder: IntegerSchema,
      pinned: z.boolean(),
    }),
  ),
});

export const ClaudeSessionSchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  customTitle: z.string().optional(),
  firstPrompt: z.string().optional(),
  openedByAgent: z.boolean().optional(),
  gitBranch: z.string().optional(),
  lastModified: NumberSchema,
  createdAt: NumberSchema.optional(),
  size: NumberSchema,
});

export const SshBrowseConnParamsSchema = z.object({
  host: z.string().min(1),
  user: z.string().min(1).optional(),
  port: PositiveIntegerSchema.check(z.lte(65_535)).optional(),
  identityFile: z.string().min(1).optional(),
  authMode: z.enum(["interactive", "key-only"]).default("interactive"),
  progressId: z.guid().optional(),
});

export const SshBrowseSessionIdSchema = z.object({ sessionId: z.guid() });

export const SshBrowseResultSchema = z.object({
  entries: z.array(DirEntrySchema),
  truncated: z.boolean(),
});

export const PeerNoteRecordingSchema = RPC_METHODS[
  "notes.transcript"
].result.shape.recordings.element
  .omit({ start: true, total: true, base: true, revision: true })
  .extend({ ms: NonnegativeNumberSchema });

export const PeerNoteReadSchema = RPC_METHODS["notes.read"].result.extend({
  transcriptRecordings: z.array(PeerNoteRecordingSchema).optional(),
});
export type PeerNoteRead = z.infer<typeof PeerNoteReadSchema>;

export const WorkspaceTestSshResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    code: SshErrorCodeSchema,
    message: z.string(),
  }),
]);

export const LspDidOpenArgsSchema = TextDocumentItemSchema.extend({
  workspaceId: WorkspaceIdPrimitive,
  workspaceRoot: z.string(),
});

export const LspWorkspaceScopedUriSchema = z.object({
  workspaceId: z.string(),
  uri: TextDocumentIdentifierSchema.shape.uri,
});

export const LspDidChangeArgsSchema = LspWorkspaceScopedUriSchema.extend({
  version: TextDocumentItemSchema.shape.version,
  contentChanges: z.array(TextDocumentContentChangeEventSchema).refine((changes) => {
    const hasFull = changes.some((change) => !("range" in change));
    const hasIncremental = changes.some((change) => "range" in change);
    return !(hasFull && hasIncremental);
  }, "contentChanges must not mix full and incremental change events"),
});

export const LspDidSaveArgsSchema = LspWorkspaceScopedUriSchema.extend({
  text: TextDocumentItemSchema.shape.text.optional(),
});

export const LspDiagnosticsEventSchema = z.object({
  workspaceId: z.string(),
  uri: TextDocumentIdentifierSchema.shape.uri,
  diagnostics: z.array(DiagnosticSchema),
});

export const LspWorkspaceResetEventSchema = z.object({
  workspaceId: z.string(),
  languageId: z.string().optional(),
  reopen: z.boolean().optional(),
});

export const LspApplyEditEventSchema = z.object({
  requestId: z.string(),
  workspaceId: z.string(),
  params: ApplyWorkspaceEditParamsSchema,
});

export const LspApplyEditResultArgsSchema = z.object({
  requestId: z.string(),
  result: ApplyWorkspaceEditResultSchema,
});

export const GitWorkspaceIdSchema = workspaceScoped({});

export const GitBranchNameSchema = z.string().min(1);

export const GitBranchTargetArgsSchema = GitWorkspaceIdSchema.extend({
  name: GitBranchNameSchema,
});

export const GitRemoteNameSchema = z.string().min(1);

export const GitAddRemoteArgsSchema = GitWorkspaceIdSchema.extend({
  name: GitRemoteNameSchema,
  url: z.string().min(1),
});

export const GitRemoteTargetArgsSchema = GitWorkspaceIdSchema.extend({
  name: GitRemoteNameSchema,
});

export const GitDeleteRemoteBranchArgsSchema = GitWorkspaceIdSchema.extend({
  remote: z.string().min(1),
  name: GitBranchNameSchema,
});

export const GitRenameBranchArgsSchema = GitWorkspaceIdSchema.extend({
  from: GitBranchNameSchema,
  to: GitBranchNameSchema,
});

export const GitSetUpstreamArgsSchema = GitWorkspaceIdSchema.extend({
  branch: GitBranchNameSchema,
  upstream: z.string().min(1).nullable(),
});

export const GitFastForwardBranchArgsSchema = GitWorkspaceIdSchema.extend({
  branch: GitBranchNameSchema,
  remote: z.string().min(1),
  remoteRef: z.string().min(1),
});

export const GitMergeArgsSchema = GitWorkspaceIdSchema.extend({
  branch: z.string().min(1),
  mode: GitMergeModeSchema.default("default"),
});

export const GitRebaseArgsSchema = GitWorkspaceIdSchema.extend({
  onto: z.string().min(1),
});

export const GitCherryPickArgsSchema = GitWorkspaceIdSchema.extend({
  sha: z.string().min(1),
});

export const GitCommitShaArgsSchema = GitWorkspaceIdSchema.extend({
  sha: z.string().min(1),
});

export const GitCommitSearchArgsSchema = GitWorkspaceIdSchema.extend({
  query: z.string(),
  limit: PositiveIntegerSchema.check(z.lte(200)).optional(),
});

export const GitResetSoftArgsSchema = GitWorkspaceIdSchema.extend({
  targetSha: z.string().min(1),
});

export const GitRelPathsArgsSchema = GitWorkspaceIdSchema.extend({
  relPaths: z.array(z.string().min(1)).min(1),
});

export const GitMarkResolvedArgsSchema = GitWorkspaceIdSchema.extend({
  paths: z.array(z.string().min(1)).min(1),
});

export const GitRelPathArgsSchema = GitWorkspaceIdSchema.extend({
  relPath: z.string().min(1),
});

export const GitDiscardChangesArgsSchema = GitRelPathsArgsSchema.extend({
  source: GitExpandedGroupKeySchema.optional(),
});

export const GitStashIndexArgsSchema = GitWorkspaceIdSchema.extend({
  index: NonnegativeIntegerSchema,
});

export const GitStashGroupArgsSchema = GitWorkspaceIdSchema.extend({
  paths: z.array(z.string().min(1)).min(1),
  message: z.string().optional(),
});

export const GitCreateTagArgsSchema = GitWorkspaceIdSchema.extend({
  name: z.string().min(1),
  ref: z.string().min(1).optional(),
  message: z.string().optional(),
});

export const GitTagTargetArgsSchema = GitWorkspaceIdSchema.extend({
  name: z.string().min(1),
});

export const GitListRemoteTagsArgsSchema = GitWorkspaceIdSchema.extend({
  remote: z.string().min(1),
});

export const GitDeleteRemoteTagArgsSchema = GitWorkspaceIdSchema.extend({
  remote: z.string().min(1),
  name: z.string().min(1),
});

export const GitPushTagsArgsSchema = GitWorkspaceIdSchema.extend({
  remote: z.string().min(1).optional(),
});

export const GitSetPanelStateArgsSchema = GitWorkspaceIdSchema.merge(GitPanelStateUpdateSchema);

export const SystemAbsPathArgsSchema = z.object({ absPath: z.string().min(1) });

export const SystemPathResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.enum(["not-absolute", "not-found", "permission-denied", "open-failed"]),
      message: z.string(),
      absPath: z.string(),
    }),
  }),
]);

export const SshConfigHostSchema = z.object({
  alias: z.string().min(1),
  host: z.string().optional(),
  user: z.string().optional(),
  port: PositiveIntegerSchema.check(z.lte(65_535)).optional(),
  identityFile: z.string().optional(),
});

export const transcriptPageResult = z.object({
  found: z.boolean(),
  lines: z.array(z.unknown()),
  truncated: z.boolean(),
  positions: z.array(NonnegativeIntegerSchema).optional(),
  snapshot: z.string().optional(),
  cursor: z.string().optional(),
  beforeAnchor: z.string().optional(),
  anchored: z.boolean().optional(),
  cutMatched: z.boolean().optional(),
  fragment: z
    .object({
      position: NonnegativeIntegerSchema,
      data: z.string(),
      first: z.boolean(),
      last: z.boolean(),
    })
    .optional(),
});

export type TranscriptPageResult = z.infer<typeof transcriptPageResult>;

export const rolloutEvent = z.object({
  kind: z.string(),
  turnId: z.string().optional(),
  text: z.string().optional(),
  images: NonnegativeIntegerSchema.optional(),
  clientId: z.string().optional(),
  tool: z.string().optional(),
  changes: z.array(z.string()).optional(),
  server: z.string().optional(),
  name: z.string().optional(),
});
export type RolloutEvent = z.infer<typeof rolloutEvent>;

export const chatPeekTail = z.object({
  offline: z.boolean(),
  claude: transcriptPageResult.optional(),
  codex: z
    .object({ found: z.boolean(), events: z.array(rolloutEvent), more: z.boolean().optional() })
    .optional(),
});
export type ChatPeekTail = z.infer<typeof chatPeekTail>;

export const printRunTranscriptResult = z.object({
  found: z.boolean(),
  lines: z.array(z.unknown()),
  next: NonnegativeIntegerSchema,
  reset: z.boolean(),
  truncated: z.boolean(),
});

export type PrintRunTranscriptResult = z.infer<typeof printRunTranscriptResult>;

export const printRunReaderResult = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), readerTabId: z.string() }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(["none", "not-found", "failed"]),
    message: z.string().optional(),
  }),
]);

export type PrintRunReaderResult = z.infer<typeof printRunReaderResult>;
