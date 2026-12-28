import { z } from "zod";
import { AgentSenderSchema, SessionsSchema } from "./rpc-sessions.js";
import {
  NonnegativeIntegerSchema,
  NonnegativeNumberSchema,
  NumberSchema,
  PositiveIntegerSchema,
  wireRecord,
} from "./validation.js";
import {
  AssistantItemSchema,
  ChatPanelPatchSchema,
  ChatPanelSchema,
  ChatStatusSchema,
  ViewItemSchema,
  ViewTaskSchema,
  ViewToolCallSchema,
} from "./view.js";

export const TranscriptRevisionSchema = z.string().min(1).max(64).optional().catch(undefined);

export const NoteCountsSchema = z.object({
  sketches: NonnegativeIntegerSchema,
  files: NonnegativeIntegerSchema,
  images: NonnegativeIntegerSchema,
  todos: NonnegativeIntegerSchema,
  todosDone: NonnegativeIntegerSchema,
});
export type NoteCounts = z.infer<typeof NoteCountsSchema>;

export const NoteRecordingInfoSchema = z.object({
  id: z.string(),
  startedAt: NumberSchema,
  ms: NonnegativeNumberSchema,
  lines: NonnegativeIntegerSchema,
  participants: z.union([z.literal("auto"), z.literal("7+"), PositiveIntegerSchema]),
  revision: TranscriptRevisionSchema,
});
export type NoteRecordingInfo = z.infer<typeof NoteRecordingInfoSchema>;

export const ChatSettingsSchema = z.object({
  agent: z.enum(["claude", "codex"]),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  permissionMode: z.string(),
  options: z.object({
    models: z.array(z.object({ id: z.string(), label: z.string() })),
    efforts: z.array(z.string()),
    modes: z.array(
      z.object({ id: z.string(), label: z.string(), dangerous: z.boolean().optional() }),
    ),
  }),
});
export type ChatSettings = z.infer<typeof ChatSettingsSchema>;

export const ChatCommandSchema = z.object({
  name: z.string(),
  description: z.string(),
  runs: z.enum(["command", "send", "settings"]),
  sets: z.enum(["model", "effort", "permissionMode"]).optional(),
  args: z.string().optional(),
  aliases: z.array(z.string()).optional(),
});
export type ChatCommand = z.infer<typeof ChatCommandSchema>;

export const ConfigValueSchema = z.union([z.boolean(), z.string().max(1000)]);

export const ChatConfigSchema = z.object({
  keys: z
    .array(
      z.object({
        key: z.string(),
        group: z.enum(["conversation", "work", "other"]),
        kind: z.enum(["boolean", "choice", "text"]),
        options: z.array(z.string()).optional(),
        value: ConfigValueSchema.optional(),
        valueUnavailable: z.literal(true).optional(),
      }),
    )
    .max(200),
  model: z.string().optional(),
  models: z
    .array(
      z.object({
        value: z.string(),
        displayName: z.string().optional(),
        resolvedModel: z.string().optional(),
        supportedEffortLevels: z.array(z.string()).optional(),
      }),
    )
    .max(100),
  outputStyles: z.array(z.string()).max(100).optional(),
  efforts: z
    .object({ level: z.string().optional(), byModel: wireRecord(z.string(), z.string()) })
    .optional(),
  shared: z.boolean().optional(),
});
export type ChatConfig = z.infer<typeof ChatConfigSchema>;

export const PastSessionSchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  at: NumberSchema,
  bytes: NonnegativeIntegerSchema.optional(),
  cwd: z.string().optional(),
  profile: z.string().optional(),
  firstPrompt: z.string().optional(),
  gitBranch: z.string().optional(),
  tabId: z.string().optional(),
});
export type PastSession = z.infer<typeof PastSessionSchema>;

export const GitLetter = z.string().length(1);

export const GitFileSchema = z.object({
  path: z.string(),
  oldPath: z.string().optional(),
  staged: GitLetter.optional(),
  unstaged: GitLetter.optional(),
});

export const DiffHunkSchema = z.object({
  oldStart: NonnegativeIntegerSchema,
  oldLines: NonnegativeIntegerSchema,
  newStart: NonnegativeIntegerSchema,
  newLines: NonnegativeIntegerSchema,
  lines: z.array(z.string()),
});
export type DiffHunk = z.infer<typeof DiffHunkSchema>;

export const MAX_LIST_ENTRIES = 2000;

export const MAX_READ_BYTES = 512 * 1024;

export const MAX_BYTES_CHUNK = 512 * 1024;

export const FileVersionSchema = z.string().min(1).max(128);

export const MAX_FILE_RESOLVE_LINKS = 64;

export const FILE_GRANT_IDLE_MS = 10 * 60_000;

export const FILE_GRANT_MAX_MS = 60 * 60_000;

export const MAX_FILE_SOURCE_PARENT_BYTES = 5 * 1024 * 1024;

export const FileGrantTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{22,64}$/);

export const FileLinkKey = z.string().min(1).max(200);
export const FileLinkRun = { runId: z.string().max(200).optional() };

export const FileLinkSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answer"), itemKey: FileLinkKey, ...FileLinkRun }),
  z.object({ kind: z.literal("received"), itemKey: FileLinkKey, ...FileLinkRun }),
  z.object({ kind: z.literal("taskEnd"), itemKey: FileLinkKey, ...FileLinkRun }),
  z.object({ kind: z.literal("streaming"), messageId: FileLinkKey, ...FileLinkRun }),
  z.object({ kind: z.literal("tool"), toolUseId: FileLinkKey, ...FileLinkRun }),
  z.object({ kind: z.literal("user"), itemKey: FileLinkKey, ...FileLinkRun }),
  z.object({ kind: z.literal("job"), taskId: FileLinkKey, ...FileLinkRun }),
  z.object({ kind: z.literal("change"), ...FileLinkRun }),
  z.object({
    kind: z.literal("file"),
    parent: z.string().min(1).max(4096),
    grant: FileGrantTokenSchema.optional(),
  }),
]);
export type FileLinkSource = z.infer<typeof FileLinkSourceSchema>;

export const FileGrantPurposeSchema = z.enum(["open", "original", "share"]);
export type FileGrantPurpose = z.infer<typeof FileGrantPurposeSchema>;

export const FileResolvedSchema = z
  .union([
    z.object({ path: z.string(), readable: z.boolean() }),
    z.object({ blocked: z.literal(true) }),
  ])
  .nullable()
  .catch(null);
export type FileResolved = z.infer<typeof FileResolvedSchema>;

export const FileAccessErrorDataSchema = z.object({
  grant: z.enum(["invalid", "required"]).optional().catch(undefined),
  reason: z.enum(["beyond"]).optional().catch(undefined),
});
export type FileAccessErrorData = z.infer<typeof FileAccessErrorDataSchema>;

export const MAX_FIND_RESULTS = 200;

export const MAX_FILE_SUGGESTIONS = 100;

export const MAX_SEARCH_MATCHES = 1000;

export const CommitHashSchema = z.string().regex(/^[0-9a-fA-F]{4,64}$/);

export const MAX_READ_ITEMS = 500;

export const ChatPageSchema = z.object({
  status: ChatStatusSchema,
  start: NonnegativeIntegerSchema,
  total: NonnegativeIntegerSchema,
  items: z.array(ViewItemSchema),
  tools: wireRecord(z.string(), ViewToolCallSchema),
  tasks: wireRecord(z.string(), ViewTaskSchema),
  agentItems: wireRecord(z.string(), z.array(AssistantItemSchema)),
});
export type ChatPage = z.infer<typeof ChatPageSchema>;

export const ChatAppendSchema = z.object({
  index: NonnegativeIntegerSchema,
  block: NonnegativeIntegerSchema,
  text: z.string(),
});
export type ChatAppend = z.infer<typeof ChatAppendSchema>;

export const ChatStreamAppendSchema = z.object({
  block: NonnegativeIntegerSchema,
  text: z.string(),
});
export type ChatStreamAppend = z.infer<typeof ChatStreamAppendSchema>;

export const ChatUpdateStatusSchema = ChatStatusSchema.extend({
  streaming: ChatStatusSchema.shape.streaming.optional(),
});

export const AgentItemsChangeSchema = z.object({
  total: NonnegativeIntegerSchema,
  items: z.array(z.object({ index: NonnegativeIntegerSchema, item: AssistantItemSchema })),
});
export type AgentItemsChange = z.infer<typeof AgentItemsChangeSchema>;

export const ChatUpdateSchema = z.object({
  watchId: z.string(),
  rev: PositiveIntegerSchema,
  status: ChatUpdateStatusSchema.optional(),
  total: NonnegativeIntegerSchema,
  items: z.array(z.object({ index: NonnegativeIntegerSchema, item: ViewItemSchema })),
  appends: z.array(ChatAppendSchema).optional(),
  streamAppends: z.array(ChatStreamAppendSchema).optional(),
  tools: wireRecord(z.string(), ViewToolCallSchema),
  tasks: wireRecord(z.string(), ViewTaskSchema),
  agentItems: wireRecord(z.string(), z.array(AssistantItemSchema)),
  agentItemChanges: wireRecord(z.string(), AgentItemsChangeSchema).optional(),
  panel: ChatPanelSchema.optional(),
  panelPatch: ChatPanelPatchSchema.optional(),
});
export type ChatUpdate = z.infer<typeof ChatUpdateSchema>;

export const DEFAULT_PEEK_TURNS = 3;
export const MAX_PEEK_TURNS = 5;
export const MAX_PEEK_BYTES = 14 * 1024;
export const MAX_PEEK_USER_TEXT = 1000;
export const MAX_PEEK_REPLY = 2000;
export const MAX_PEEK_RECEIVED_TEXT = 300;
export const MAX_PEEK_SENDER = 200;
export const MAX_PEEK_STREAMING = 1000;
export const MAX_PEEK_TOOLS = 8;
export const MAX_PEEK_TOOL_NAME = 64;

export function codePointText(max: number) {
  return z.string().check(({ value, issues }) => {
    if (value.length <= max) return;
    let count = 0;
    for (const _ of value) {
      count += 1;
      if (count > max) {
        issues.push({ code: "custom", message: `At most ${max} characters`, input: value });
        return;
      }
    }
  });
}

export const ChatPeekTurnSchema = z.object({
  user: z
    .object({
      text: codePointText(MAX_PEEK_USER_TEXT),
      images: NonnegativeIntegerSchema,
      files: PositiveIntegerSchema.optional(),
    })
    .optional(),
  received: z
    .object({
      from: codePointText(MAX_PEEK_SENDER),
      text: codePointText(MAX_PEEK_RECEIVED_TEXT),
    })
    .optional(),
  reply: codePointText(MAX_PEEK_REPLY),
  tools: wireRecord(
    z.string().min(1).pipe(codePointText(MAX_PEEK_TOOL_NAME)),
    PositiveIntegerSchema,
  ).check(({ value, issues }) => {
    if (Object.keys(value).length > MAX_PEEK_TOOLS) {
      issues.push({
        code: "custom",
        message: `At most ${MAX_PEEK_TOOLS} tools`,
        input: value,
      });
    }
  }),
  otherTools: PositiveIntegerSchema.optional(),
});
export type ChatPeekTurn = z.infer<typeof ChatPeekTurnSchema>;

export const ChatPeekSchema = z.object({
  status: z.object({
    running: z.boolean(),
    phase: z.string().max(32).optional(),
    streaming: codePointText(MAX_PEEK_STREAMING).optional(),
  }),
  more: z.literal(true).optional(),
  turns: z.array(ChatPeekTurnSchema).max(MAX_PEEK_TURNS),
  waiting: z
    .object({
      kind: z.enum(["permission", "question", "plan"]),
      tool: z.string().min(1).pipe(codePointText(MAX_PEEK_TOOL_NAME)).optional(),
    })
    .optional()
    .catch(undefined),
  unavailable: z.enum(["offline", "missing"]).optional(),
});
export type ChatPeek = z.infer<typeof ChatPeekSchema>;

export const TerminalCaretSchema = z.object({
  line: NonnegativeIntegerSchema,
  column: NonnegativeIntegerSchema,
});
export type TerminalCaret = z.infer<typeof TerminalCaretSchema>;

export const TerminalUpdateSchema = z.object({
  watchId: z.string(),
  rev: PositiveIntegerSchema,
  start: NonnegativeIntegerSchema,
  text: z.string(),
  dropped: NonnegativeIntegerSchema.optional(),
  caret: TerminalCaretSchema.optional(),
});
export type TerminalUpdate = z.infer<typeof TerminalUpdateSchema>;

export const SessionsUpdateSchema = SessionsSchema.extend({ watchId: z.string() });
export type SessionsUpdate = z.infer<typeof SessionsUpdateSchema>;

export const MAX_FILE_WRITE_BYTES = 20 * 1024 ** 3;

export const FileScope = {
  anywhere: z.literal(true).optional(),
};
export const FileTransferRef = {
  transferId: z.guid().optional(),
};
export const FileUploadRef = {
  ...FileScope,
  uploadId: z.string().min(1).max(64),
  from: AgentSenderSchema.optional(),
};
export const FileSha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

export const Ok = z.object({});
export const RemoteControlState = z.object({ enabled: z.boolean(), url: z.string().optional() });

export const VoiceSuggestionTarget = z.object({
  workspaceId: z.string(),
  note: z.string().min(1).max(300),
  recording: z.string().min(1).max(64).optional(),
});
export const VoiceSuggestionsResult = z.object({
  noteId: z.string(),
  recordingId: z.string(),
  suggestions: z.array(z.object({ speaker: z.string(), name: z.string().max(80) })),
});

export const TaskStartSchema = z.union([
  z.object({ agent: z.enum(["claude", "codex"]) }),
  z.object({ command: z.string().max(10000) }),
]);

export const ProfileTokensSchema = PositiveIntegerSchema.check(z.lte(2_147_483_647));
export const ProfilePairNamesSchema = z.array(z.string().max(128)).max(64);

export const ProfileConnectionViewSchema = z.object({
  method: z.string().min(1).max(32),
  preset: z.string().max(32).optional(),
  baseUrl: z.string().max(2048).optional(),
  baseUrlRedacted: z.boolean().optional(),
  auth: z.string().max(32).optional(),
  models: z
    .array(
      z.object({
        id: z.string().min(1).max(256),
        label: z.string().max(128).optional(),
        contextWindow: ProfileTokensSchema.optional(),
        reasoning: z.string().max(16).optional(),
      }),
    )
    .max(128)
    .optional(),
  defaultModel: z.string().max(256).optional(),
  lightModel: z.string().max(256).optional(),
  contextWindow: ProfileTokensSchema.optional(),
  advanced: z
    .object({
      timeoutMs: ProfileTokensSchema.optional(),
      maxOutputTokens: ProfileTokensSchema.optional(),
      disableExperimentalBetas: z.boolean().optional(),
      retries: NonnegativeIntegerSchema.check(z.lte(100)).optional(),
      streamIdleTimeoutMs: ProfileTokensSchema.optional(),
      headers: ProfilePairNamesSchema.optional(),
      query: ProfilePairNamesSchema.optional(),
    })
    .optional(),
});
export type ProfileConnectionView = z.infer<typeof ProfileConnectionViewSchema>;

export const MAX_MARK_SEEN = 500;
