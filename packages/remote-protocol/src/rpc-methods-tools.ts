import { z } from "zod";
import {
  AgentViewChangeSchema,
  AgentViewSchema,
  LayoutChangeSchema,
  WorkspaceLayoutSchema,
} from "./layout.js";
import {
  CommitHashSchema,
  DiffHunkSchema,
  GitFileSchema,
  MAX_BYTES_CHUNK,
  NoteCountsSchema,
  NoteRecordingInfoSchema,
  Ok,
  TaskStartSchema,
  TranscriptRevisionSchema,
  VoiceSuggestionsResult,
  VoiceSuggestionTarget,
} from "./rpc-content.js";
import {
  AgentSenderSchema,
  ImageMediaTypeSchema,
  InstructionLayerSchema,
  InstructionProfileId,
  InstructionWrite,
  MAX_ATTACHMENT_BYTES,
  MAX_NOTE_MARKDOWN_PAGE,
  MAX_RECORDING_AUDIO_BYTES,
  MAX_RECORDING_PART_LINES,
  MAX_RECORDING_TAKES,
  MAX_TRANSCRIPT_LINES,
  ReadBy,
  RecordingAudioMediaTypeSchema,
  RecordingIdSchema,
  RecordingLineSchema,
  RequestKeySchema,
  TabRef,
} from "./rpc-sessions.js";
import {
  IntegerSchema,
  NonnegativeIntegerSchema,
  NonnegativeNumberSchema,
  NumberSchema,
  PositiveIntegerSchema,
  wireRecord,
} from "./validation.js";

export const toolMethods = {
  "system.stats": {
    capability: "system.stats",
    params: z.object({ workspaceId: z.string() }),
    result: z.object({
      cpu: NumberSchema.check(z.gte(0)).check(z.lte(100)).nullable(),
      memUsed: NonnegativeNumberSchema,
      memTotal: NumberSchema.check(z.gt(0)),
    }),
  },

  "git.status": {
    capability: "git",
    params: z.object({ workspaceId: z.string() }),
    result: z.object({
      branch: z.string().nullable(),
      upstream: z.string().optional(),
      ahead: NonnegativeIntegerSchema,
      behind: NonnegativeIntegerSchema,
      topLevel: z.string().min(1).max(4096).optional().catch(undefined),
      files: z.array(GitFileSchema),
      truncated: z.boolean().optional(),
    }),
  },
  "git.diff": {
    capability: "git",
    params: z.object({
      workspaceId: z.string(),
      path: z.string().min(1).max(4096),
      staged: z.boolean().optional(),
      commit: CommitHashSchema.optional(),
    }),
    result: z.object({
      path: z.string(),
      oldPath: z.string().optional(),
      binary: z.boolean().optional(),
      hunks: z.array(DiffHunkSchema),
      truncated: z.boolean().optional(),
    }),
  },
  "git.log": {
    capability: "git",
    params: z.object({
      workspaceId: z.string(),
      limit: PositiveIntegerSchema.check(z.lte(200)).optional(),
      skip: NonnegativeIntegerSchema.optional(),
    }),
    result: z.object({
      commits: z.array(
        z.object({
          hash: z.string(),
          subject: z.string(),
          author: z.string(),
          at: NumberSchema,
          refs: z.array(z.string()).optional(),
        }),
      ),
    }),
  },
  "git.show": {
    capability: "git",
    params: z.object({ workspaceId: z.string(), hash: CommitHashSchema }),
    result: z.object({
      hash: z.string(),
      parents: z.array(z.string()),
      subject: z.string(),
      body: z.string().optional(),
      author: z.string(),
      at: NumberSchema,
      files: z.array(
        z.object({
          path: z.string(),
          oldPath: z.string().optional(),
          status: z.string(),
        }),
      ),
      truncated: z.boolean().optional(),
    }),
  },
  "notes.list": {
    capability: "notes",
    params: z.object({ workspaceId: z.string(), ...ReadBy }),
    result: z.object({
      notes: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          updatedAt: NumberSchema,
          recordings: NonnegativeIntegerSchema.optional(),
          recordingMs: NonnegativeNumberSchema.optional().catch(undefined),
          people: NonnegativeIntegerSchema.optional().catch(undefined),
          counts: NoteCountsSchema.optional().catch(undefined),
          excerpt: z.string().optional().catch(undefined),
        }),
      ),
    }),
  },
  "notes.read": {
    capability: "notes",
    params: z.object({
      workspaceId: z.string(),
      note: z.string().min(1).max(300),
      transcriptOnly: z.boolean().optional(),
      withoutTranscript: z.literal(true).optional(),
      markdownStart: NonnegativeIntegerSchema.optional(),
      markdownLimit: PositiveIntegerSchema.check(z.lte(MAX_NOTE_MARKDOWN_PAGE)).optional(),
      ...ReadBy,
    }),
    result: z.object({
      id: z.string(),
      title: z.string(),
      updatedAt: NumberSchema,
      markdown: z.string(),
      markdownStart: NonnegativeIntegerSchema.optional(),
      markdownTotal: NonnegativeIntegerSchema.optional(),
      transcript: z.string(),
      recordings: z.array(NoteRecordingInfoSchema).optional(),
    }),
  },
  "notes.transcript": {
    capability: "notes",
    params: z.object({
      workspaceId: z.string(),
      note: z.string().min(1).max(300),
      recording: z.string().min(1).max(64).optional(),
      start: NonnegativeIntegerSchema.optional(),
      limit: PositiveIntegerSchema.check(z.lte(MAX_TRANSCRIPT_LINES)).optional(),
      ...ReadBy,
    }),
    result: z.object({
      id: z.string(),
      title: z.string(),
      recordings: z.array(
        z.object({
          id: z.string(),
          startedAt: NumberSchema,
          participants: z.union([z.literal("auto"), z.literal("7+"), PositiveIntegerSchema]),
          start: NonnegativeIntegerSchema.optional(),
          total: NonnegativeIntegerSchema.optional(),
          base: TranscriptRevisionSchema,
          revision: TranscriptRevisionSchema,
          lines: z.array(
            z.object({
              id: z.string(),
              startMs: NonnegativeNumberSchema,
              endMs: NonnegativeNumberSchema,
              speaker: z.string(),
              speakerLabel: z.string(),
              speakerName: z.string().nullable(),
              text: z.string(),
            }),
          ),
        }),
      ),
    }),
  },
  "browser.permissions": {
    capability: "chat.read",
    params: z.object({ workspaceId: z.string(), ...ReadBy }),
    result: z.object({
      global: wireRecord(z.string(), z.boolean()),
      sites: z.array(
        z.object({
          origin: z.string(),
          permission: z.string(),
          decision: z.enum(["allow", "block"]),
        }),
      ),
    }),
  },
  "browser.devtools": {
    capability: "chat.control",
    params: z.object({ ...TabRef, from: AgentSenderSchema }),
    result: Ok,
  },
  "settings.instructions": {
    capability: "settings.instructions",
    params: z.object({
      workspaceId: z.string(),
      agent: z.enum(["claude", "codex"]),
      profileId: InstructionProfileId.optional(),
      from: AgentSenderSchema,
    }),
    result: z.object({
      layers: z.array(InstructionLayerSchema),
      instructions: z.string(),
    }),
  },
  "settings.instructions.set": {
    capability: "chat.control",
    params: z.discriminatedUnion("layer", [
      InstructionWrite.extend({ layer: z.enum(["all", "claude", "codex", "workspace"]) }),
      InstructionWrite.extend({ layer: z.literal("profile"), profileId: InstructionProfileId }),
    ]),
    result: Ok,
  },
  "notes.speakers": {
    capability: "chat.control",
    params: z.object({
      workspaceId: z.string(),
      note: z.string().min(1).max(300),
      recording: z.string().min(1).max(64).optional(),
      change: z.discriminatedUnion("op", [
        z.object({
          op: z.literal("rename"),
          speaker: z.string().min(1).max(100),
          name: z.string().max(80),
        }),
        z.object({
          op: z.literal("merge"),
          from: z.string().min(1).max(100),
          into: z.string().min(1).max(100),
        }),
        z.object({
          op: z.literal("move"),
          first: z.string().min(1).max(100),
          last: z.string().min(1).max(100),
          into: z.string().min(1).max(100),
        }),
        z.object({
          op: z.literal("regroup"),
          participants: z.union([
            z.literal("auto"),
            IntegerSchema.check(z.gte(1)).check(z.lte(50)),
          ]),
        }),
      ]),
      from: AgentSenderSchema,
    }),
    result: z.object({ noteId: z.string(), recordingId: z.string() }),
  },
  "notes.voiceSuggestions.list": {
    capability: "notes",
    params: VoiceSuggestionTarget.extend(ReadBy),
    result: VoiceSuggestionsResult,
  },
  "notes.voiceSuggestions.change": {
    capability: "chat.control",
    params: VoiceSuggestionTarget.extend({
      action: z.object({
        op: z.enum(["accept", "reject"]),
        speaker: z.string().min(1).max(100),
        name: z.string().trim().min(1).max(80),
      }),
      from: AgentSenderSchema,
    }),
    result: VoiceSuggestionsResult,
  },
  "notes.voiceNames.list": {
    capability: "notes",
    params: z.object(ReadBy),
    result: z.object({ names: z.array(z.string().max(80)) }),
  },
  "notes.voiceNames.delete": {
    capability: "chat.control",
    params: z.object({
      workspaceId: z.string(),
      name: z.string().trim().min(1).max(80).optional(),
      from: AgentSenderSchema,
    }),
    result: Ok,
  },
  "layout.get": {
    capability: "chat.read",
    params: z.object({ workspaceId: z.string(), ...ReadBy }),
    result: WorkspaceLayoutSchema,
  },
  "layout.change": {
    capability: "chat.control",
    params: z.object({
      workspaceId: z.string(),
      change: LayoutChangeSchema,
      from: AgentSenderSchema,
    }),
    result: z.object({
      groupId: z.string().optional(),
      closed: NonnegativeIntegerSchema.optional(),
    }),
  },
  "agentView.get": {
    capability: "chat.read",
    params: z.object({ ...ReadBy }),
    result: AgentViewSchema,
  },
  "agentView.change": {
    capability: "chat.control",
    params: z.object({
      workspaceId: z.string(),
      change: AgentViewChangeSchema,
      from: AgentSenderSchema,
    }),
    result: z.object({
      panelId: z.string().optional(),
      removed: NonnegativeIntegerSchema.optional(),
      key: z.string().optional(),
      tabId: z.string().optional(),
    }),
  },
  "worktree.new": {
    capability: "chat.control",
    params: z.object({
      workspaceId: z.string(),
      name: z.string().trim().min(1).max(200),
      prompt: z.string().max(50000),
      start: TaskStartSchema.optional(),
      show: z.boolean(),
      from: AgentSenderSchema,
    }),
    result: z.object({
      workspaceId: z.string(),
      tabId: z.string().optional(),
      start: TaskStartSchema,
    }),
  },
  "worktree.remove": {
    capability: "chat.control",
    params: z.object({
      workspaceId: z.string(),
      force: z.boolean(),
      deleteBranch: z.boolean(),
      from: AgentSenderSchema,
    }),
    result: Ok,
  },
  "chat.entryItem": {
    capability: "chat.read",
    params: z.object({ ...TabRef, i: NonnegativeIntegerSchema, ...ReadBy }),
    result: z.object({ itemKey: z.string(), kind: z.string(), text: z.string().optional() }),
  },
  "chat.instructions.set": {
    capability: "chat.control",
    params: z.object({ ...TabRef, text: z.string().max(5000), from: AgentSenderSchema.optional() }),
    result: z.object({ instructions: z.string() }),
  },
  "chat.instructions": {
    capability: "chat.read",
    params: z.object({ ...TabRef, ...ReadBy }),
    result: z.object({
      instructions: z.string(),
      session: z.string().optional(),
      layers: z.array(InstructionLayerSchema).optional(),
    }),
  },
  "notes.attach": {
    capability: "notes",
    params: z.object({
      workspaceId: z.string(),
      noteId: z.string(),
      mediaType: ImageMediaTypeSchema,
      data: z
        .string()
        .min(1)
        .max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4),
      name: z.string().max(200).optional(),
    }),
    result: z.object({ src: z.string() }),
  },
  "notes.create": {
    capability: "notes.write",
    params: z.object({
      workspaceId: z.string(),
      title: z.string().max(200).optional(),
      key: RequestKeySchema,
    }),
    result: z.object({ id: z.string(), title: z.string() }),
  },
  "notes.recording.add": {
    capability: "notes.write",
    params: z.object({
      workspaceId: z.string(),
      noteId: z.string().min(1).max(64),
      recording: z.object({
        id: RecordingIdSchema,
        startedAt: NumberSchema.optional(),
        language: z.string().max(40).optional(),
        durationMs: NonnegativeNumberSchema.optional(),
        skipSummary: z.boolean().optional(),
        audioOnly: z.boolean().optional(),
      }),
      seq: NonnegativeIntegerSchema,
      last: z.boolean(),
      lines: z.array(RecordingLineSchema).max(MAX_RECORDING_PART_LINES),
    }),
    result: z.object({
      noteId: z.string(),
      recordingId: z.string(),
      lines: NonnegativeIntegerSchema.optional(),
    }),
  },
  "notes.recording.audio": {
    capability: "notes.audio",
    params: z.object({
      workspaceId: z.string(),
      noteId: z.string().min(1).max(64),
      recordingId: RecordingIdSchema,
      takes: PositiveIntegerSchema.check(z.lte(MAX_RECORDING_TAKES)),
      take: NonnegativeIntegerSchema.check(z.lt(MAX_RECORDING_TAKES)),
      offsetMs: NonnegativeNumberSchema,
      seconds: NonnegativeNumberSchema,
      mediaType: RecordingAudioMediaTypeSchema,
      size: PositiveIntegerSchema.check(z.lte(MAX_RECORDING_AUDIO_BYTES)),
      offset: NonnegativeIntegerSchema.check(z.lt(MAX_RECORDING_AUDIO_BYTES)),
      data: z
        .string()
        .min(1)
        .max(Math.ceil(MAX_BYTES_CHUNK / 3) * 4),
      last: z.boolean(),
    }),
    result: z.object({ received: NonnegativeIntegerSchema }),
  },
  "notes.delete": {
    capability: "notes.delete",
    params: z.object({
      workspaceId: z.string(),
      noteId: z.string().min(1).max(64),
    }),
    result: z.object({}),
  },
} as const;
