import { z } from "zod";
import { RpcIdSchema, readableList } from "./rpc-envelope.js";
import {
  IntegerSchema,
  NonnegativeIntegerSchema,
  NonnegativeNumberSchema,
  NumberSchema,
  PositiveIntegerSchema,
} from "./validation.js";

export const RemoteWorkspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  parentId: z.string().optional(),
  manager: z.boolean().optional(),
  pinned: z.boolean().optional(),
  color: z.string().max(16).optional().catch(undefined),
  git: z
    .object({
      branch: z.string().nullable(),
      ahead: NonnegativeIntegerSchema,
      behind: NonnegativeIntegerSchema,
      uncommitted: NonnegativeIntegerSchema,
    })
    .optional(),
});
export type RemoteWorkspace = z.infer<typeof RemoteWorkspaceSchema>;

export const SessionStateSchema = z.enum(["needs-you", "running", "new-result", "idle", "ended"]);
export type SessionState = z.infer<typeof SessionStateSchema>;

export const MAX_SESSION_AGENTS = 8;
export const MAX_AGENT_DESCRIPTION = 120;

export const MAX_CHAT_RUNS = 20;
export const MAX_RUN_TEXT = 16_000;

export const RunStateSchema = z.enum([
  "running",
  "permissionPending",
  "completed",
  "stopped",
  "failed",
]);

export const ChatRunSchema = z.object({
  id: z.string().max(200),
  program: z.enum(["claude", "codex"]).optional(),
  endpoint: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  description: z.string().max(MAX_AGENT_DESCRIPTION).optional(),
  prompt: z.string().max(MAX_RUN_TEXT).optional(),
  start: NumberSchema,
  end: NumberSchema.optional(),
  state: RunStateSchema,
  toolCount: NonnegativeIntegerSchema,
  failedCount: NonnegativeIntegerSchema,
  toolsTold: z.boolean().optional(),
  exitCode: IntegerSchema.optional(),
  sessionId: z.string().max(200).optional(),
  current: z.string().max(200).optional(),
  last: z.string().max(MAX_RUN_TEXT).optional(),
  tools: z
    .array(
      z.object({
        id: z.string().max(200),
        name: z.string().max(200),
        target: z.string().max(2000).optional(),
        note: z.string().max(2000).optional(),
        start: NumberSchema,
        end: NumberSchema.optional(),
        failed: z.boolean().optional(),
        error: z.string().max(2000).optional(),
        background: z.boolean().optional(),
        denied: z.boolean().optional(),
      }),
    )
    .max(30)
    .optional(),
  messages: z
    .array(z.object({ at: NumberSchema, text: z.string().max(MAX_RUN_TEXT) }))
    .max(20)
    .optional(),
  answer: z.string().max(MAX_RUN_TEXT).optional(),
});
export type ChatRun = z.infer<typeof ChatRunSchema>;

export const RemoteSessionAgentSchema = z.object({
  id: z.string().max(200),
  kind: z.enum(["subagent", "print"]),
  program: z.enum(["claude", "codex"]).optional(),
  type: z.string().max(60).optional(),
  description: z.string().max(MAX_AGENT_DESCRIPTION).optional(),
  state: z.enum(["running", "permissionPending", "completed", "stopped", "failed"]),
  start: NumberSchema,
});
export type RemoteSessionAgent = z.infer<typeof RemoteSessionAgentSchema>;

export const MAX_SESSION_OPENER_NAME = 120;

export const MAX_SESSION_GOAL = 200;

export const RemoteSessionGoalSchema = z.object({
  objective: z.string().max(MAX_SESSION_GOAL),
  status: z.string().max(40),
  running: z.boolean(),
  setAt: NumberSchema.optional(),
  usedSeconds: NonnegativeNumberSchema.optional(),
  usedAt: NumberSchema.optional(),
  startedAt: NumberSchema.optional(),
});
export type RemoteSessionGoal = z.infer<typeof RemoteSessionGoalSchema>;

export const RemoteSessionSchema = z.object({
  workspaceId: z.string(),
  tabId: z.string(),
  kind: z.enum(["claude", "codex", "terminal"]),
  title: z.string(),
  state: SessionStateSchema,
  failed: z.literal(true).optional(),
  since: NumberSchema.optional(),
  last: z.string().optional(),
  profile: z.string().optional(),
  cwd: z.string().optional(),
  agent: z.string().max(40).optional(),
  waiting: z
    .object({
      kind: z.enum(["permission", "question", "plan"]),
      text: z.string(),
      requestId: z.string().optional(),
      always: z.boolean().optional(),
      subagent: z.boolean().optional(),
    })
    .optional()
    .catch(undefined),
  agents: readableList(RemoteSessionAgentSchema, MAX_SESSION_AGENTS).optional(),
  openedBy: z
    .object({
      workspaceId: z.string().max(64),
      tabId: z.string().max(64),
      kind: z.enum(["tab", "terminal"]).optional().catch(undefined),
      agent: z.enum(["claude", "codex"]).optional().catch(undefined),
      name: z.string().max(MAX_SESSION_OPENER_NAME).optional(),
      device: z
        .object({
          id: z.string().max(64),
          name: z.string().max(MAX_SESSION_OPENER_NAME).optional(),
        })
        .optional(),
    })
    .optional()
    .catch(undefined),
  limitWait: z.object({ at: NumberSchema }).optional().catch(undefined),
  goal: RemoteSessionGoalSchema.optional().catch(undefined),
  unstarted: z.literal(true).optional().catch(undefined),
});
export type RemoteSession = z.infer<typeof RemoteSessionSchema>;

export const ConsentAnswerSchema = z.enum(["once", "session", "deny"]);
export type ConsentAnswer = z.infer<typeof ConsentAnswerSchema>;

export const MAX_CONSENT_RESOLUTIONS = 64;

export const RemoteConsentResolutionSchema = z.object({
  id: z.string(),
  reason: z.enum(["answered", "timeout", "cancelled"]),
});
export type RemoteConsentResolution = z.infer<typeof RemoteConsentResolutionSchema>;

export const RemoteConsentSchema = z.object({
  id: z.string(),
  at: NumberSchema,
  expiresAt: NumberSchema,
  expiresInMs: NonnegativeIntegerSchema,
  from: z.object({
    device: z.object({ id: z.string(), name: z.string() }).optional(),
    manager: z.boolean().optional(),
    workspaceId: z.string(),
    workspaceName: z.string().optional(),
    tabId: z.string(),
    name: z.string().optional(),
  }),
  workspaceId: z.string(),
  change: z.object({
    kind: z.string(),
    detail: z.string().optional(),
    body: z.string().optional(),
    instructionEdit: z
      .object({
        layer: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("all") }),
          z.object({ kind: z.literal("agent"), agent: z.enum(["claude", "codex"]) }),
          z.object({
            kind: z.literal("profile"),
            agent: z.enum(["claude", "codex"]),
            name: z.string(),
            id: z.string(),
            showId: z.boolean().optional(),
          }),
          z.object({ kind: z.literal("workspace"), name: z.string() }),
        ]),
        clear: z.boolean(),
      })
      .optional(),
    profileAdd: z
      .object({
        agent: z.enum(["claude", "codex"]),
        folder: z.string(),
        connection: z.enum(["account", "api-key", "custom"]),
        endpoint: z.string().optional(),
      })
      .optional(),
    pathKind: z.enum(["network"]).optional().catch(undefined),
  }),
  eachTime: z.boolean(),
  answerable: z.boolean(),
  untimed: z.literal(true).optional(),
  kind: z.literal("cross-workspace").optional().catch(undefined),
  scope: z
    .object({ workspaceName: z.string(), worktreeName: z.string().optional() })
    .optional()
    .catch(undefined),
  allowScopes: z
    .object({
      once: z.literal("once"),
      session: z.enum(["chat-session", "until-restart"]).optional(),
    })
    .optional()
    .catch(undefined),
});
export type RemoteConsent = z.infer<typeof RemoteConsentSchema>;

export const RemoteRecordingSchema = z.object({
  workspaceId: z.string(),
  noteId: z.string(),
  title: z.string(),
  recordedMs: NonnegativeNumberSchema,
  at: NumberSchema,
  paused: z.boolean(),
});
export type RemoteRecording = z.infer<typeof RemoteRecordingSchema>;

export const SessionsSchema = z.object({
  workspaces: z.array(RemoteWorkspaceSchema),
  sessions: readableList(RemoteSessionSchema),
  incompleteWorkspaces: z.array(z.string()).optional(),
  consents: readableList(RemoteConsentSchema).optional(),
  consentResolutions: readableList(
    RemoteConsentResolutionSchema,
    MAX_CONSENT_RESOLUTIONS,
  ).optional(),
  recording: RemoteRecordingSchema.optional(),
});

export const TabRef = { workspaceId: z.string(), tabId: z.string() };

export const RequestKeySchema = z.string().min(8).max(64);

export const AgentSenderSchema = z.object({
  kind: z.enum(["tab", "terminal", "manager"]),
  agent: z.string().min(1).max(40).optional(),
  workspaceId: z.string().min(1).max(100),
  tabId: z.string().min(1).max(100),
  name: z.string().max(200).optional(),
  waits: z.boolean().optional(),
});
export type AgentSender = z.infer<typeof AgentSenderSchema>;

export const ReadBy = { from: AgentSenderSchema.optional() };
export const InstructionProfileId = z.string().min(1).max(64);
export const InstructionWrite = z.object({
  workspaceId: z.string(),
  text: z.string().max(5000),
  from: AgentSenderSchema,
});
export const InstructionLayerSchema = z.object({
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("all") }),
    z.object({ kind: z.literal("agent"), agent: z.enum(["claude", "codex"]) }),
    z.object({ kind: z.literal("profile"), id: z.string() }),
    z.object({ kind: z.literal("workspace"), id: z.string() }),
  ]),
  title: z.string(),
  text: z.string(),
});

export const TERMINAL_KEYS = [
  "enter",
  "tab",
  "shift-tab",
  "esc",
  "space",
  "backspace",
  "delete",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  "ctrl-a",
  "ctrl-b",
  "ctrl-c",
  "ctrl-d",
  "ctrl-e",
  "ctrl-f",
  "ctrl-g",
  "ctrl-h",
  "ctrl-i",
  "ctrl-j",
  "ctrl-k",
  "ctrl-l",
  "ctrl-m",
  "ctrl-n",
  "ctrl-o",
  "ctrl-p",
  "ctrl-q",
  "ctrl-r",
  "ctrl-s",
  "ctrl-t",
  "ctrl-u",
  "ctrl-v",
  "ctrl-w",
  "ctrl-x",
  "ctrl-y",
  "ctrl-z",
] as const;
export const TerminalKeySchema = z.enum(TERMINAL_KEYS);
export type TerminalKey = z.infer<typeof TerminalKeySchema>;

export const AGENT_CONSENT_MS = 90_000;

export const UNTIMED_CONSENT_SCHEMA = "0.29.0";

export const RUN_ITEMS_SCHEMA = "0.30.0";

export const NOTE_PAGES_SCHEMA = "0.31.0";

export const FILE_GRANTS_SCHEMA = "0.40.0";

export const UNSTARTED_TERMINALS_SCHEMA = "0.53.0";

export const REQUEST_CANCEL = "request.cancel";
export const RequestCancelSchema = z.object({ id: RpcIdSchema });
export type RequestCancel = z.infer<typeof RequestCancelSchema>;

export const MAX_AGENT_REQUESTS_PER_MINUTE = 20;

export const MAX_DEVICE_AGENT_REQUESTS_PER_MINUTE = 60;

export const MAX_WAIT_MS = 10_000;

export const ChatWaitStateSchema = z.enum(["working", "asking", "idle", "error", "closed"]);

export const SessionEventSchema = z.object({
  seq: PositiveIntegerSchema,
  at: NumberSchema,
  workspaceId: z.string(),
  tabId: z.string(),
  title: z.string(),
  kind: z.enum(["terminal", "claude", "codex"]),
  agent: z.string().optional(),
  from: z.string().nullable(),
  to: z.string(),
  message: z.string().optional(),
});
export type SessionEvent = z.infer<typeof SessionEventSchema>;

export const MAX_FOLDERS = 1000;

export const MAX_ATTACHMENTS = 4;
export const MAX_DICTATION_HEARD = 4000;

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export const MAX_ATTACHMENT_BYTES = 560 * 1024;

export const MAX_IMAGE_EDGE = 4096;

export const ImageMediaTypeSchema = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const MAX_LISTED_NOTES = 500;

export const MAX_TRANSCRIPT_LINES = 1000;

export const MAX_RECORDING_PART_LINES = 2000;

export const MAX_RECORDING_LINES = 100_000;

export const MAX_RECORDING_LINE_TEXT = 4000;

export const MAX_RECORDING_TAKES = 999;

export const MAX_RECORDING_AUDIO_BYTES = 90 * 1024 * 1024;

export const RecordingAudioMediaTypeSchema = z.literal("audio/mp4");

export const RecordingIdSchema = z.string().regex(/^r[0-9a-z]{6,12}[0-9a-f]{4}$/);

export const RecordingLineSchema = z.object({
  speaker: z.string().min(1).max(40),
  startMs: NonnegativeNumberSchema,
  endMs: NonnegativeNumberSchema,
  text: z.string().max(MAX_RECORDING_LINE_TEXT),
});
export type RecordingLine = z.infer<typeof RecordingLineSchema>;

export const MAX_NOTE_MARKDOWN_PAGE = 262_144;
