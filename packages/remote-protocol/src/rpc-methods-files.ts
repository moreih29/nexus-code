import { z } from "zod";
import {
  FileGrantPurposeSchema,
  FileGrantTokenSchema,
  FileLinkSourceSchema,
  FileResolvedSchema,
  FileScope,
  FileSha256Schema,
  FileTransferRef,
  FileUploadRef,
  FileVersionSchema,
  MAX_BYTES_CHUNK,
  MAX_FILE_RESOLVE_LINKS,
  MAX_FILE_WRITE_BYTES,
  MAX_FIND_RESULTS,
  MAX_READ_BYTES,
  MAX_SEARCH_MATCHES,
  Ok,
  TerminalCaretSchema,
} from "./rpc-content.js";
import {
  AgentSenderSchema,
  ConsentAnswerSchema,
  ImageMediaTypeSchema,
  MAX_IMAGE_EDGE,
  MAX_WAIT_MS,
  ReadBy,
  RequestKeySchema,
  TabRef,
  TerminalKeySchema,
} from "./rpc-sessions.js";
import { NonnegativeIntegerSchema, NumberSchema, PositiveIntegerSchema } from "./validation.js";

export const fileMethods = {
  "terminal.read": {
    capability: "terminal.read",
    params: z.object({
      ...TabRef,
      lines: PositiveIntegerSchema.check(z.lte(5000)).optional(),
      ansi: z.boolean().optional(),
      ...ReadBy,
    }),
    result: z.object({ text: z.string(), caret: TerminalCaretSchema.optional() }),
  },
  "terminal.watch": {
    capability: "terminal.read",
    params: z.object({
      ...TabRef,
      lines: PositiveIntegerSchema.check(z.lte(5000)).optional(),
      ansi: z.boolean().optional(),
      scrolls: z.boolean().optional(),
    }),
    result: z.object({
      text: z.string(),
      watchId: z.string(),
      caret: TerminalCaretSchema.optional(),
    }),
  },
  "terminal.older": {
    capability: "terminal.read",
    params: z.object({ watchId: z.string(), before: PositiveIntegerSchema.optional() }),
    result: z.object({
      rev: NonnegativeIntegerSchema,
      text: z.string(),
      before: PositiveIntegerSchema.optional(),
    }),
  },
  "terminal.unwatch": {
    capability: "terminal.read",
    params: z.object({ watchId: z.string() }),
    result: Ok,
  },
  "terminal.input": {
    capability: "terminal.control",
    params: z.object({
      ...TabRef,
      text: z
        .string()
        .max(64 * 1024)
        .optional(),
      typed: z.boolean().optional(),
      keys: z.array(TerminalKeySchema).max(64).optional(),
      enter: z.boolean().optional(),
      from: AgentSenderSchema.optional(),
    }),
    result: z.object({ at: NumberSchema.optional() }),
  },
  "terminal.wait": {
    capability: "terminal.read",
    params: z.object({
      ...TabRef,
      timeoutMs: PositiveIntegerSchema.check(z.lte(MAX_WAIT_MS)).optional(),
      after: NumberSchema.optional(),
      exit: z.boolean().optional(),
      match: z.string().min(1).max(1000).optional(),
      quietMs: PositiveIntegerSchema.check(z.lte(600_000)).optional(),
      ...ReadBy,
    }),
    result: z.object({
      done: z.boolean(),
      state: z.string(),
      message: z.string().optional(),
    }),
  },
  "terminal.answer": {
    capability: "chat.control",
    params: z.object({
      ...TabRef,
      requestId: z.string(),
      decision: z.enum(["allow", "allowAlways", "deny", "denyStop"]),
      from: AgentSenderSchema.optional(),
    }),
    result: Ok,
  },
  "terminal.shells": {
    capability: "terminal.read",
    params: z.object({ workspaceId: z.string(), ...ReadBy }),
    result: z.object({
      shells: z.array(z.object({ id: z.string(), name: z.string(), isDefault: z.boolean() })),
    }),
  },
  "terminal.open": {
    capability: "terminal.control",
    params: z.object({
      workspaceId: z.string(),
      shell: z.string().min(1).max(200).optional(),
      folder: z.string().min(1).max(4096).optional(),
      command: z.string().min(1).max(10_000).optional(),
      title: z.string().min(1).max(200).optional(),
      profile: z.string().min(1).max(100).optional(),
      key: RequestKeySchema.optional(),
      from: AgentSenderSchema.optional(),
    }),
    result: z.object({ tabId: z.string() }),
  },
  "terminal.rename": {
    capability: "terminal.control",
    params: z.object({ ...TabRef, ...ReadBy, title: z.string().max(200) }),
    result: z.object({ title: z.string() }),
  },
  "terminal.resize": {
    capability: "terminal.control",
    params: z.object({
      ...TabRef,
      cols: PositiveIntegerSchema.check(z.gte(2), z.lte(1000)),
      rows: PositiveIntegerSchema.check(z.lte(500)),
    }),
    result: z.object({ applied: z.boolean() }),
  },
  "terminal.close": {
    capability: "terminal.control",
    params: z.object({
      ...TabRef,
      force: z.boolean().optional(),
      from: AgentSenderSchema.optional(),
    }),
    result: Ok,
  },

  "consent.answer": {
    capability: "chat.control",
    params: z.object({ id: z.string(), answer: ConsentAnswerSchema }),
    result: Ok,
  },

  "files.list": {
    capability: "files",
    params: z.object({
      workspaceId: z.string(),
      path: z.string().max(4096),
      ...FileScope,
      ...FileTransferRef,
      writeTarget: z.literal(true).optional(),
      ...ReadBy,
    }),
    result: z.object({
      path: z.string(),
      entries: z.array(
        z.object({
          name: z.string(),
          kind: z.enum(["file", "dir", "link"]),
          size: NonnegativeIntegerSchema.optional(),
        }),
      ),
      truncated: z.boolean().optional(),
    }),
  },
  "files.read": {
    capability: "files",
    params: z.object({
      workspaceId: z.string(),
      path: z.string().min(1).max(4096),
      ...FileScope,
      ...FileTransferRef,
      ...ReadBy,
      grant: FileGrantTokenSchema.optional(),
      maxBytes: PositiveIntegerSchema.check(z.lte(MAX_READ_BYTES)).optional(),
      maxEdge: PositiveIntegerSchema.check(z.lte(MAX_IMAGE_EDGE)).optional(),
      as: z.literal("bytes").optional(),
      offset: NonnegativeIntegerSchema.optional(),
      length: NonnegativeIntegerSchema.check(z.lte(MAX_BYTES_CHUNK)).optional(),
      versioned: z.literal(true).optional(),
      ifVersion: FileVersionSchema.optional(),
      requireVersion: FileVersionSchema.optional(),
    }),
    result: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("notModified"),
        version: FileVersionSchema,
      }),
      z.object({
        kind: z.literal("text"),
        path: z.string(),
        text: z.string(),
        size: NonnegativeIntegerSchema,
        truncated: z.boolean(),
        version: FileVersionSchema.optional(),
      }),
      z.object({
        kind: z.literal("image"),
        path: z.string(),
        mediaType: ImageMediaTypeSchema,
        data: z.string(),
        size: NonnegativeIntegerSchema,
        version: FileVersionSchema.optional(),
      }),
      z.object({
        kind: z.literal("binary"),
        path: z.string(),
        size: NonnegativeIntegerSchema,
        version: FileVersionSchema.optional(),
      }),
      z.object({
        kind: z.literal("bytes"),
        path: z.string(),
        data: z.string(),
        offset: NonnegativeIntegerSchema,
        size: NonnegativeIntegerSchema,
        version: FileVersionSchema.optional(),
      }),
    ]),
  },
  "files.resolve": {
    capability: "files.grants",
    params: z.object({
      workspaceId: z.string(),
      tabId: z.string(),
      links: z
        .array(
          z.object({
            href: z.string().min(1).max(4096),
            source: FileLinkSourceSchema,
          }),
        )
        .min(1)
        .max(MAX_FILE_RESOLVE_LINKS),
      from: AgentSenderSchema.optional(),
    }),
    result: z.object({ found: z.array(FileResolvedSchema) }),
  },
  "files.grant": {
    capability: "files.grants",
    params: z.object({
      workspaceId: z.string(),
      tabId: z.string(),
      href: z.string().min(1).max(4096),
      source: FileLinkSourceSchema,
      purpose: FileGrantPurposeSchema,
      from: AgentSenderSchema.optional(),
    }),
    result: z.object({
      path: z.string(),
      grant: FileGrantTokenSchema.optional(),
      expiresInMs: PositiveIntegerSchema.optional(),
      idleMs: PositiveIntegerSchema.optional(),
    }),
  },
  "files.write.begin": {
    capability: "files.write",
    params: z.object({
      ...FileScope,
      ...FileTransferRef,
      workspaceId: z.string(),
      path: z.string().min(1).max(4096),
      size: NonnegativeIntegerSchema.check(z.lte(MAX_FILE_WRITE_BYTES)),
      from: AgentSenderSchema,
    }),
    result: z.object({ uploadId: z.string() }),
  },
  "files.write.chunk": {
    capability: "agents",
    params: z.object({
      ...FileUploadRef,
      offset: NonnegativeIntegerSchema.check(z.lte(MAX_FILE_WRITE_BYTES)),
      data: z
        .string()
        .min(1)
        .max(Math.ceil(MAX_BYTES_CHUNK / 3) * 4),
    }),
    result: Ok,
  },
  "files.write.end": {
    capability: "agents",
    params: z.object({ ...FileUploadRef, sha256: FileSha256Schema }),
    result: z.object({
      path: z.string(),
      size: NonnegativeIntegerSchema,
      sha256: FileSha256Schema,
    }),
  },
  "files.write.abort": {
    capability: "agents",
    params: z.object(FileUploadRef),
    result: Ok,
  },
  "files.mkdir": {
    capability: "files.write",
    params: z.object({
      ...FileScope,
      ...FileTransferRef,
      workspaceId: z.string(),
      path: z.string().min(1).max(4096),
      from: AgentSenderSchema,
    }),
    result: z.object({ path: z.string() }),
  },
  "files.find": {
    capability: "files",
    params: z.object({
      workspaceId: z.string(),
      query: z.string().min(1).max(256),
      limit: PositiveIntegerSchema.check(z.lte(MAX_FIND_RESULTS)).optional(),
    }),
    result: z.object({
      files: z.array(z.string()),
      truncated: z.boolean().optional(),
    }),
  },
  "files.search": {
    capability: "files",
    params: z.object({
      workspaceId: z.string(),
      query: z.string().min(1).max(1024),
      regex: z.boolean().optional(),
      caseSensitive: z.boolean().optional(),
      wholeWord: z.boolean().optional(),
      include: z.array(z.string().max(256)).max(32).optional(),
      exclude: z.array(z.string().max(256)).max(32).optional(),
      limit: PositiveIntegerSchema.check(z.lte(MAX_SEARCH_MATCHES)).optional(),
    }),
    result: z.object({
      files: z.array(
        z.object({
          path: z.string(),
          matches: z.array(
            z.object({
              line: PositiveIntegerSchema,
              column: NonnegativeIntegerSchema,
              length: NonnegativeIntegerSchema,
              text: z.string(),
              textStart: NonnegativeIntegerSchema.optional(),
            }),
          ),
        }),
      ),
      truncated: z.boolean().optional(),
    }),
  },
} as const;
