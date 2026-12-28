import { z } from "zod";
import {
  MAX_MARK_SEEN,
  Ok,
  PastSessionSchema,
  ProfileConnectionViewSchema,
} from "./rpc-content.js";
import { readableList } from "./rpc-envelope.js";
import {
  ReadBy,
  RemoteWorkspaceSchema,
  SessionEventSchema,
  SessionsSchema,
  TabRef,
} from "./rpc-sessions.js";
import { NonnegativeIntegerSchema, NumberSchema, PositiveIntegerSchema } from "./validation.js";
import { ViewUsageMeterSchema } from "./view.js";

export const sessionMethods = {
  "sessions.list": {
    capability: "sessions",
    params: z.object({ ...ReadBy }),
    result: SessionsSchema,
  },
  "sessions.watch": {
    capability: "sessions",
    params: Ok,
    result: SessionsSchema.extend({ watchId: z.string() }),
  },
  "sessions.unwatch": {
    capability: "sessions",
    params: z.object({ watchId: z.string() }),
    result: Ok,
  },
  "sessions.reorder": {
    capability: "sessions.reorder",
    params: z.object({ workspaceId: z.string(), tabIds: z.array(z.string()).max(500) }),
    result: Ok,
  },
  "sessions.markSeen": {
    capability: "sessions.markSeen",
    params: z.object({
      seen: z
        .array(z.object({ ...TabRef, upTo: z.number() }))
        .min(1)
        .max(MAX_MARK_SEEN),
    }),
    result: z.object({ marked: NonnegativeIntegerSchema }),
  },
  "events.read": {
    capability: "sessions",
    params: z.object({
      since: NonnegativeIntegerSchema.optional(),
      limit: PositiveIntegerSchema.check(z.lte(500)).optional(),
      ...ReadBy,
    }),
    result: z.object({
      events: readableList(SessionEventSchema),
      cursor: NonnegativeIntegerSchema,
      more: z.boolean(),
    }),
  },
  "profiles.list": {
    capability: "sessions",
    params: z.object({
      agent: z.enum(["claude", "codex"]).optional(),
      workspaceId: z.string().optional(),
      connection: z.boolean().optional(),
      profile: z.string().min(1).max(64).optional(),
      ...ReadBy,
    }),
    result: z.object({
      profiles: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          agent: z.enum(["claude", "codex"]),
          isDefault: z.boolean(),
          workspaceDefault: z.boolean().optional(),
          path: z.string().optional(),
          color: z.string().max(16).optional().catch(undefined),
          connection: ProfileConnectionViewSchema.optional().catch(undefined),
          hasKey: z.boolean().optional().catch(undefined),
        }),
      ),
    }),
  },
  "profiles.usage": {
    capability: "profiles.usage",
    params: z.object({
      agent: z.enum(["claude", "codex"]).optional(),
      profile: z.string().min(1).max(64).optional(),
      workspaceId: z.string().optional(),
      refresh: z.boolean().optional(),
      ...ReadBy,
    }),
    result: z.object({
      profiles: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          agent: z.enum(["claude", "codex"]),
          status: z.enum(["fresh", "stale", "unavailable", "not-subscription"]),
          fetchedAt: NumberSchema.optional(),
          limits: z.array(
            ViewUsageMeterSchema.extend({ fetchedAt: NumberSchema, stale: z.boolean() }),
          ),
        }),
      ),
    }),
  },
  "folders.list": {
    capability: "workspace.create",
    params: z.object({
      path: z.string().min(1).max(4096).optional(),
      hidden: z.boolean().optional(),
    }),
    result: z.object({
      path: z.string(),
      parent: z.string().optional(),
      home: z.string(),
      roots: z.array(z.string()).optional(),
      entries: z.array(z.object({ name: z.string() })),
      truncated: z.boolean().optional(),
    }),
  },
  "workspace.create": {
    capability: "workspace.create",
    params: z.object({
      path: z.string().min(1).max(4096),
      name: z.string().trim().min(1).max(200).optional(),
    }),
    result: z.object({ workspace: RemoteWorkspaceSchema, created: z.boolean() }),
  },
  "workspace.edit": {
    capability: "workspace.edit",
    params: z.object({
      workspaceId: z.string(),
      name: z.string().trim().min(1).max(200).optional(),
      color: z.string().min(1).max(16).optional(),
      pinned: z.boolean().optional(),
    }),
    result: z.object({ workspace: RemoteWorkspaceSchema }),
  },
  "history.list": {
    capability: "chat.read",
    params: z.object({
      workspaceId: z.string(),
      agent: z.enum(["claude", "codex"]),
      query: z.string().max(200).optional(),
      ...ReadBy,
      limit: PositiveIntegerSchema.check(z.lte(200)).optional(),
    }),
    result: z.object({ sessions: z.array(PastSessionSchema) }),
  },
} as const;
