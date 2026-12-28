import { z } from "zod";
import {
  IntegerSchema,
  NonnegativeIntegerSchema,
  NumberSchema,
} from "../../../packages/remote-protocol/src/validation";
import { InstructionTextSchema } from "../chat/instructions";
import { WorkspaceIdSchema as WorkspaceIdPrimitive } from "../types/workspace-id";

import { type ChannelDefinition, call, listen } from "./contract-procedures";
import {
  ChatTabOrReaderSchema,
  ClaudeSessionSchema,
  chatPeekTail,
  PtyWorkspaceTabSchema,
  printRunReaderResult,
  printRunTranscriptResult,
  transcriptPageResult,
} from "./contract-schemas";

export const chatContracts = {
  chat: {
    call: {
      start: call(
        PtyWorkspaceTabSchema.extend({
          cwd: z.string(),
          resume: z.string().max(4096).optional(),
          fork: z.boolean().optional(),
          resumeAt: z.string().max(128).optional(),
          instructions: InstructionTextSchema.optional(),
          resetLog: z.boolean().optional(),
          connectionChanged: z.boolean().optional(),
          usageOnly: z.boolean().optional(),
          profileId: z.string().max(64).optional(),
        }),
        z.discriminatedUnion("ok", [
          z.object({
            ok: z.literal(true),
            pid: IntegerSchema,
            attached: z.boolean(),
            version: z.string().nullable(),
          }),
          z.object({
            ok: z.literal(false),
            reason: z.enum(["not-found", "failed"]),
            message: z.string(),
          }),
        ]),
      ),
      codexStart: call(
        PtyWorkspaceTabSchema.extend({
          cwd: z.string(),
          resetLog: z.boolean().optional(),
          connectionChanged: z.boolean().optional(),
          profileId: z.string().max(64).optional(),
        }),
        z.discriminatedUnion("ok", [
          z.object({
            ok: z.literal(true),
            pid: IntegerSchema,
            attached: z.boolean(),
            version: z.string().nullable(),
            canonicalCwd: z.string().optional(),
          }),
          z.object({
            ok: z.literal(false),
            reason: z.enum(["not-found", "failed"]),
            message: z.string(),
          }),
        ]),
      ),
      send: call(
        ChatTabOrReaderSchema.extend({
          message: z.record(z.string(), z.unknown()),
          profileId: z.string().max(64).optional(),
          instructions: InstructionTextSchema.optional(),
        }),
        z.void(),
      ),
      stop: call(PtyWorkspaceTabSchema, z.void()),
      close: call(ChatTabOrReaderSchema, z.void()),
      replay: call(
        PtyWorkspaceTabSchema.extend({ afterSeq: NonnegativeIntegerSchema.optional() }),
        z.object({
          found: z.boolean(),
          running: z.boolean(),
          truncated: z.boolean(),
          lastSeq: IntegerSchema,
        }),
      ),
      attach: call(
        PtyWorkspaceTabSchema.extend({
          name: z.string().min(1).max(255),
          data: z.string().max(28 * 1024 * 1024),
        }),
        z.object({ path: z.string() }),
      ),
      attachRoot: call(
        z.object({ workspaceId: WorkspaceIdPrimitive }),
        z.object({ root: z.string().nullable() }),
      ),
      pruneAttachments: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          keepTabIds: z.array(z.string().max(128)).max(10_000),
          keepSlots: z.array(z.string().max(300)).max(5_000).optional(),
          capOnly: z.boolean().optional(),
        }),
        z.void(),
      ),
      touchAttachments: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          slots: z.array(z.string().max(300)).max(5_000),
        }),
        z.void(),
      ),
      removeAttachments: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          slots: z.array(z.string().max(300)).max(5_000),
          exceptThread: z
            .object({
              threadId: z.string().max(128),
              profileId: z.string().max(64).optional(),
            })
            .optional(),
        }),
        z.void(),
      ),
      historySlots: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          agent: z.enum(["claude", "codex"]),
          conversation: z.string().max(128),
          profileId: z.string().max(64).optional(),
        }),
        z.object({
          slots: z.array(z.string().max(300)).max(5_000),
          found: z.boolean(),
          truncated: z.boolean(),
        }),
      ),
      sessionFile: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          sessionId: z.string().max(128),
          profileId: z.string().max(64).optional(),
        }),
        z.object({ found: z.boolean(), path: z.string().optional() }),
      ),
      stageThread: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          threadId: z.string().max(128),
          fromProfileId: z.string().max(64).optional(),
          toProfileId: z.string().max(64).optional(),
        }),
        z.object({ found: z.boolean() }),
      ),
      transcript: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          sessionId: z.string().max(128),
          profileId: z.string().max(64).optional(),
        }),
        z.object({
          found: z.boolean(),
          lines: z.array(z.unknown()),
          truncated: z.boolean(),
        }),
      ),
      printRunTranscript: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          tabId: z.string().max(128),
          runId: z.string().max(200),
          from: NonnegativeIntegerSchema.optional(),
        }),
        printRunTranscriptResult,
      ),
      printRunReader: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          tabId: z.string().max(128),
          runId: z.string().max(200),
        }),
        printRunReaderResult,
      ),
      transcriptPage: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          sessionId: z.string().max(128),
          profileId: z.string().max(64).optional(),
          cursor: z.string().max(128).optional(),
          beforeAnchor: z.string().max(64).optional(),
          upTo: z.string().max(128).optional(),
          before: z.array(z.string().max(128)).optional(),
        }),
        transcriptPageResult,
      ),
      peekTail: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          agent: z.enum(["claude", "codex"]),
          sessionId: z.string().max(128),
          profileId: z.string().max(64).optional(),
          turns: z.number().int().min(1).max(10).optional(),
          cursor: z.string().max(128).optional(),
        }),
        chatPeekTail,
      ),
      subagentTranscript: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          sessionId: z.string().max(128),
          agentId: z.string().max(128).optional(),
          toolUseId: z.string().max(128).optional(),
          profileId: z.string().max(64).optional(),
        }),
        z.object({
          found: z.boolean(),
          lines: z.array(z.unknown()),
          truncated: z.boolean(),
        }),
      ),
      claudeConfig: call(
        z.object({ workspaceId: WorkspaceIdPrimitive, profileId: z.string().max(64).optional() }),
        z.object({
          found: z.boolean(),
          values: z.record(z.string(), z.union([z.string(), NumberSchema, z.boolean()])),
          shared: z.boolean().optional(),
        }),
      ),
      setClaudePermissionMode: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          mode: z.string().min(1).max(64),
          profileId: z.string().max(64).optional(),
        }),
        z.void(),
      ),
      oauthListen: call(z.object({}), z.object({ id: z.string(), redirectUri: z.string() })),
      oauthWait: call(
        z.object({ id: z.string().max(64) }),
        z.object({ url: z.string().nullable() }),
      ),
      oauthCancel: call(z.object({ id: z.string().max(64) }), z.void()),
      cli: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          cwd: z.string().max(4096),
          profileId: z.string().max(64).optional(),
          command: z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("agents") }),
            z.object({
              kind: z.literal("background"),
              sessionId: z
                .string()
                .regex(/^[0-9A-Za-z-]{1,128}$/)
                .optional(),
              model: z
                .string()
                .regex(/^[0-9A-Za-z][0-9A-Za-z._:[\]-]{0,127}$/)
                .optional(),
              prompt: z.string().max(100_000).optional(),
            }),
            z.object({ kind: z.literal("stop"), id: z.string().regex(/^[0-9A-Za-z_-]{1,128}$/) }),
            z.object({ kind: z.literal("plugins") }),
            z.object({ kind: z.literal("configUsage") }),
            z.object({
              kind: z.literal("plugin"),
              action: z.enum(["install", "enable", "disable", "update", "uninstall"]),
              plugin: z
                .string()
                .regex(/^[0-9A-Za-z][0-9A-Za-z._-]{0,127}(@[0-9A-Za-z][0-9A-Za-z._-]{0,127})?$/),
              scope: z.enum(["user", "project", "local"]).optional(),
            }),
          ]),
        }),
        z.object({
          code: IntegerSchema,
          stdout: z.string(),
          stderr: z.string(),
          timedOut: z.boolean().optional(),
        }),
      ),
      sessions: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          cwd: z.string().max(4096),
          profileId: z.string().max(64).optional(),
        }),
        z.array(ClaudeSessionSchema),
      ),
      deleteSession: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          cwd: z.string().max(4096),
          sessionId: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z_-]{7,127}$/),
          profileId: z.string().max(64).optional(),
        }),
        z.object({ deleted: z.boolean() }),
      ),
      fileSizes: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          paths: z.array(z.string().max(4096)).max(500),
        }),
        z.record(z.string(), NumberSchema),
      ),
    },
    listen: {
      line: listen(
        PtyWorkspaceTabSchema.extend({
          seq: IntegerSchema,
          dir: z.enum(["out", "in", "sys"]),
          message: z.unknown().optional(),
          text: z.string().optional(),
          at: NumberSchema.optional(),
          replay: z.boolean().optional(),
        }),
      ),
      exit: listen(
        PtyWorkspaceTabSchema.extend({
          code: IntegerSchema.nullable(),
          signal: z.string().optional(),
          stderrTail: z.string().optional(),
          stopped: z.boolean().optional(),
        }),
      ),
      held: listen(z.object({ workspaceId: WorkspaceIdPrimitive })),
      resync: listen(z.object({ workspaceId: WorkspaceIdPrimitive })),
    },
  },
} as const satisfies Record<string, ChannelDefinition>;
