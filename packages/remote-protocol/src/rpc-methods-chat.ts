import { z } from "zod";
import {
  ChatCommandSchema,
  ChatConfigSchema,
  ChatPageSchema,
  ChatPeekSchema,
  ChatSettingsSchema,
  ConfigValueSchema,
  MAX_BYTES_CHUNK,
  MAX_FILE_SUGGESTIONS,
  MAX_PEEK_TURNS,
  MAX_READ_ITEMS,
  Ok,
  RemoteControlState,
} from "./rpc-content.js";
import {
  AgentSenderSchema,
  ChatRunSchema,
  ChatWaitStateSchema,
  ImageMediaTypeSchema,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_CHAT_RUNS,
  MAX_DICTATION_HEARD,
  MAX_IMAGE_EDGE,
  MAX_UPLOAD_BYTES,
  MAX_WAIT_MS,
  ReadBy,
  RequestKeySchema,
  TabRef,
} from "./rpc-sessions.js";
import {
  NonnegativeIntegerSchema,
  NumberSchema,
  PositiveIntegerSchema,
  wireRecord,
} from "./validation.js";
import {
  ChatPanelSchema,
  ChatWorkKindSchema,
  ClientNonceSchema,
  ViewAgentRowSchema,
  ViewTaskSchema,
  ViewToolCallSchema,
} from "./view.js";

export const chatMethods = {
  "chat.read": {
    capability: "chat.read",
    params: z.object({
      ...TabRef,
      before: NonnegativeIntegerSchema.optional(),
      limit: PositiveIntegerSchema.check(z.lte(MAX_READ_ITEMS)).optional(),
      ...ReadBy,
    }),
    result: ChatPageSchema,
  },
  "chat.peek": {
    capability: "chat.peek",
    params: z.object({
      ...TabRef,
      turns: PositiveIntegerSchema.check(z.lte(MAX_PEEK_TURNS)).optional(),
      ...ReadBy,
    }),
    result: ChatPeekSchema,
  },
  "chat.watch": {
    capability: "chat.read",
    params: z.object({
      ...TabRef,
      limit: PositiveIntegerSchema.check(z.lte(MAX_READ_ITEMS)).optional(),
      appends: z.boolean().optional(),
      work: z.boolean().optional(),
    }),
    result: ChatPageSchema.extend({ watchId: z.string(), panel: ChatPanelSchema.optional() }),
  },
  "chat.unwatch": {
    capability: "chat.read",
    params: z.object({ watchId: z.string() }),
    result: Ok,
  },
  "chat.settings": {
    capability: "chat.read",
    params: z.object(TabRef),
    result: ChatSettingsSchema,
  },
  "chat.commands": {
    capability: "chat.read",
    params: z.object({ ...TabRef, ...ReadBy }),
    result: z.object({ commands: z.array(ChatCommandSchema) }),
  },
  "chat.panel": {
    capability: "chat.read",
    params: z.object({ ...TabRef, ...ReadBy }),
    result: ChatPanelSchema,
  },
  "chat.work": {
    capability: "chat.read",
    params: z.object({
      ...TabRef,
      kind: ChatWorkKindSchema,
      before: NonnegativeIntegerSchema.optional(),
      limit: PositiveIntegerSchema.check(z.lte(MAX_READ_ITEMS)).optional(),
    }),
    result: z.object({
      start: NonnegativeIntegerSchema,
      total: NonnegativeIntegerSchema,
      tasks: z.array(ViewTaskSchema),
      agents: z.array(ViewAgentRowSchema),
    }),
  },
  "chat.workItem": {
    capability: "chat.read",
    params: z.object({ ...TabRef, kind: ChatWorkKindSchema, id: z.string().max(200) }),
    result: z.object({
      task: ViewTaskSchema.optional(),
      agent: ViewAgentRowSchema.optional(),
      truncated: z.boolean().optional(),
    }),
  },
  "chat.tool": {
    capability: "chat.read",
    params: z.object({
      ...TabRef,
      toolUseId: z.string(),
      runId: z.string().max(200).optional(),
      cli: z.literal(true).optional(),
      ...ReadBy,
    }),
    result: ViewToolCallSchema.extend({ index: NonnegativeIntegerSchema.optional() }),
  },
  "chat.original": {
    capability: "chat.read",
    params: z.object({ ...TabRef, path: z.string().min(1).max(4096) }),
    result: z.object({ before: z.string().nullable() }),
  },
  "chat.wait": {
    capability: "chat.read",
    params: z.object({
      ...TabRef,
      timeoutMs: PositiveIntegerSchema.check(z.lte(MAX_WAIT_MS)).optional(),
      after: NumberSchema.optional(),
      ...ReadBy,
    }),
    result: z.object({
      done: z.boolean(),
      state: ChatWaitStateSchema,
      message: z.string().optional(),
    }),
  },
  "chat.image": {
    capability: "chat.read",
    params: z.object({
      ...TabRef,
      ...ReadBy,
      runId: z.string().max(200).optional(),
      maxEdge: PositiveIntegerSchema.check(z.lte(MAX_IMAGE_EDGE)).optional(),
      versioned: z.literal(true).optional(),
      ifVersion: z.string().min(1).max(128).optional(),
      ref: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("user"),
          itemKey: z.string(),
          index: NonnegativeIntegerSchema,
        }),
        z.object({
          kind: z.literal("tool"),
          toolUseId: z.string(),
          index: NonnegativeIntegerSchema,
        }),
        z.object({
          kind: z.literal("held"),
          id: z.string(),
          index: NonnegativeIntegerSchema,
        }),
      ]),
    }),
    result: z.object({
      mediaType: ImageMediaTypeSchema,
      data: z.string(),
      version: z.string().min(1).max(128).optional(),
      notModified: z.literal(true).optional(),
      width: PositiveIntegerSchema.optional(),
      height: PositiveIntegerSchema.optional(),
    }),
  },

  "chat.send": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      text: z.string(),
      clientNonce: ClientNonceSchema.optional(),
      attachments: z.array(z.string()).max(MAX_ATTACHMENTS).optional(),
      from: AgentSenderSchema.optional(),
      when: z.enum(["next", "now", "after"]).optional(),
      dictation: z.object({ heard: z.string().max(MAX_DICTATION_HEARD) }).optional(),
    }),
    result: z.object({
      remoteControl: RemoteControlState.optional(),
      at: NumberSchema.optional(),
      heldId: z.string().optional(),
      clientNonce: ClientNonceSchema.optional(),
      itemKey: z.string().optional(),
    }),
  },
  "chat.fileSuggestions": {
    capability: "chat.read",
    params: z.object({ ...TabRef, query: z.string().max(256), ...ReadBy }),
    result: z.object({ paths: z.array(z.string()).max(MAX_FILE_SUGGESTIONS) }),
  },
  "chat.unqueue": {
    capability: "chat.control",
    params: z.object({ ...TabRef, ...ReadBy, id: z.string() }),
    result: z.object({ text: z.string() }),
  },
  "chat.editHeld": {
    capability: "chat.control",
    params: z.object({ ...TabRef, ...ReadBy, id: z.string(), text: z.string() }),
    result: Ok,
  },
  "chat.withdraw": {
    capability: "chat.control",
    params: z.object({ ...TabRef, ...ReadBy, itemKey: z.string() }),
    result: z.object({ withdrawn: z.boolean() }),
  },
  "chat.hurry": {
    capability: "chat.control",
    params: z.object(TabRef),
    result: Ok,
  },
  "chat.attach": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      ...ReadBy,
      mediaType: ImageMediaTypeSchema,
      data: z
        .string()
        .min(1)
        .max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4),
    }),
    result: z.object({ attachmentId: z.string() }),
  },
  "chat.upload.begin": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      ...ReadBy,
      name: z.string().min(1).max(255),
      size: PositiveIntegerSchema.check(z.lte(MAX_UPLOAD_BYTES)),
      mediaType: z.string().min(1).max(255).optional(),
    }),
    result: z.object({ uploadId: z.string() }),
  },
  "chat.upload.chunk": {
    capability: "chat.control",
    params: z.object({
      uploadId: z.string().min(1).max(64),
      offset: NonnegativeIntegerSchema.check(z.lte(MAX_UPLOAD_BYTES)),
      data: z
        .string()
        .min(1)
        .max(Math.ceil(MAX_BYTES_CHUNK / 3) * 4),
    }),
    result: Ok,
  },
  "chat.upload.end": {
    capability: "chat.control",
    params: z.object({ uploadId: z.string().min(1).max(64) }),
    result: z.object({ attachmentId: z.string() }),
  },
  "chat.answer": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      requestId: z.string(),
      decision: z.enum(["allow", "deny"]),
      message: z.string().optional(),
      updatedInput: z.record(z.string(), z.unknown()).optional(),
      stop: z.boolean().optional(),
      always: z.array(NonnegativeIntegerSchema).optional(),
      planMode: z.enum(["acceptEdits", "default"]).optional(),
      from: AgentSenderSchema.optional(),
    }),
    result: Ok,
  },
  "chat.interrupt": {
    capability: "chat.control",
    params: z.object({ ...TabRef, from: AgentSenderSchema.optional() }),
    result: Ok,
  },
  "chat.restart": {
    capability: "chat.control",
    params: z.object(TabRef),
    result: Ok,
  },
  "chat.checkSignIn": {
    capability: "chat.control",
    params: z.object(TabRef),
    result: z.object({ signedOut: z.boolean() }),
  },
  "chat.configure": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      model: z.string().min(1).max(100).optional(),
      effort: z.string().min(1).max(100).optional(),
      permissionMode: z.string().min(1).max(100).optional(),
      from: AgentSenderSchema.optional(),
    }),
    result: ChatSettingsSchema,
  },
  "chat.profile": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      ...ReadBy,
      profile: z.string().min(1).max(100),
      fresh: z.boolean().optional(),
      stop: z.boolean().optional(),
    }),
    result: z.object({ from: z.string(), to: z.string() }),
  },
  "chat.config": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      set: z
        .object({
          changes: wireRecord(z.string().max(100), ConfigValueSchema),
          effort: z.string().max(50).optional(),
        })
        .optional(),
    }),
    result: z.object({ config: ChatConfigSchema.optional() }),
  },
  "chat.mcp": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      server: z.string().min(1).max(200),
      action: z.enum(["reconnect", "enable", "disable", "signIn", "signedIn"]),
      redirectUri: z.string().max(2048).optional(),
      callbackUrl: z.string().max(16_384).optional(),
    }),
    result: z.object({ authUrl: z.string().optional(), back: z.boolean().optional() }),
  },
  "chat.command": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      ...ReadBy,
      name: z.string().min(1).max(100),
      args: z.string().max(10_000).optional(),
    }),
    result: z.object({
      remoteControl: RemoteControlState.optional(),
      message: z.string().optional(),
      card: z.boolean().optional(),
      tabId: z.string().optional(),
    }),
  },
  "chat.stopTask": {
    capability: "chat.control",
    params: z.object({ ...TabRef, taskId: z.string() }),
    result: Ok,
  },
  "chat.runs": {
    capability: "chat.read",
    params: z.object({ ...TabRef }),
    result: z.object({ runs: z.array(ChatRunSchema).max(MAX_CHAT_RUNS) }),
  },
  "chat.run": {
    capability: "chat.read",
    params: z.object({ ...TabRef, runId: z.string().max(200) }),
    result: z.object({ run: ChatRunSchema }),
  },
  "chat.runRead": {
    capability: "chat.read",
    params: z.object({
      ...TabRef,
      runId: z.string().max(200),
      before: NonnegativeIntegerSchema.optional(),
      limit: PositiveIntegerSchema.check(z.lte(MAX_READ_ITEMS)).optional(),
      ...ReadBy,
    }),
    result: ChatPageSchema,
  },
  "chat.stopRun": {
    capability: "chat.control",
    params: z.object({ ...TabRef, runId: z.string().max(200) }),
    result: z.object({ stopped: z.boolean() }),
  },
  "chat.rename": {
    capability: "chat.control",
    params: z.object({ ...TabRef, ...ReadBy, title: z.string().max(200) }),
    result: z.object({ title: z.string() }),
  },
  "chat.resume": {
    capability: "chat.control",
    params: z.object({
      ...ReadBy,
      workspaceId: z.string(),
      agent: z.enum(["claude", "codex"]),
      sessionId: z.string(),
      tabId: z.string().optional(),
    }),
    result: z.object({ tabId: z.string() }),
  },
  "chat.rewindPreview": {
    capability: "chat.read",
    params: z.object({ ...TabRef, ...ReadBy, itemKey: z.string() }),
    result: z.object({
      canRewind: z.boolean(),
      error: z.string().optional(),
      filesChanged: z.array(z.string()),
      insertions: NonnegativeIntegerSchema,
      deletions: NonnegativeIntegerSchema,
    }),
  },
  "chat.rewind": {
    capability: "chat.control",
    params: z.object({ ...TabRef, ...ReadBy, itemKey: z.string(), files: z.boolean() }),
    result: Ok,
  },
  "chat.fork": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      ...ReadBy,
      itemKey: z.string().optional(),
      key: RequestKeySchema.optional(),
    }),
    result: z.object({ tabId: z.string(), draft: z.string().optional() }),
  },
  "chat.background": {
    capability: "chat.control",
    params: z.object({ ...TabRef, toolUseId: z.string() }),
    result: Ok,
  },
  "chat.remoteControl": {
    capability: "chat.control",
    params: z.object({ ...TabRef, ...ReadBy, enabled: z.boolean() }),
    result: RemoteControlState.partial(),
  },
  "chat.new": {
    capability: "chat.control",
    params: z.object({
      workspaceId: z.string(),
      agent: z.enum(["claude", "codex"]),
      prompt: z.string().optional(),
      model: z.string().min(1).max(100).optional(),
      effort: z.string().min(1).max(100).optional(),
      permissionMode: z.string().min(1).max(100).optional(),
      profile: z.string().min(1).max(100).optional(),
      folder: z.string().min(1).max(4096).optional(),
      key: RequestKeySchema.optional(),
      from: AgentSenderSchema.optional(),
    }),
    result: z.object({
      tabId: z.string(),
      error: z.string().optional(),
    }),
  },
  "chat.close": {
    capability: "chat.control",
    params: z.object({ ...TabRef, from: AgentSenderSchema.optional() }),
    result: Ok,
  },
} as const;
