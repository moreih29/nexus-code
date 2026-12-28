import { z } from "zod";
import {
  IntegerSchema,
  PositiveIntegerSchema,
} from "../../../packages/remote-protocol/src/validation";
import { PortForwardSchema, WorkspaceForwardsSchema, WorkspacePortsSchema } from "../pty/ports";
import { ShellChoiceSchema, ShellInfoSchema } from "../pty/shell";
import {
  SshAuthCancelArgsSchema,
  SshAuthPromptSchema,
  SshAuthRespondArgsSchema,
} from "../ssh/auth-prompt";
import { TabMetaSchema } from "../types/tab";
import {
  SshBrowseProgressEventSchema,
  WorkspaceConnectionChangedEventSchema,
  WorkspaceConnectionProgressEventSchema,
  WorkspaceMetaSchema,
  WorkspaceTaskSchema,
} from "../types/workspace";
import { WorkspaceIdSchema as WorkspaceIdPrimitive } from "../types/workspace-id";

import { type ChannelDefinition, call, listen } from "./contract-procedures";
import {
  PtyWorkspaceTabSchema,
  SshBrowseConnParamsSchema,
  SshBrowseResultSchema,
  SshBrowseSessionIdSchema,
  SshConfigHostSchema,
  WorkspaceCreateArgsSchema,
  WorkspaceIdSchema,
  WorkspaceReorderArgsSchema,
  WorkspaceReorderedEventSchema,
  WorkspaceTestSshArgsSchema,
  WorkspaceTestSshResultSchema,
  WorkspaceUpdateArgsSchema,
} from "./contract-schemas";

export const workspaceContracts = {
  workspace: {
    call: {
      list: call(z.void(), z.array(WorkspaceMetaSchema)),
      connectionSnapshot: call(z.void(), z.array(WorkspaceConnectionChangedEventSchema)),
      create: call(WorkspaceCreateArgsSchema, WorkspaceMetaSchema),
      createAndConnect: call(WorkspaceCreateArgsSchema, WorkspaceMetaSchema),
      update: call(WorkspaceUpdateArgsSchema, WorkspaceMetaSchema),
      reorder: call(WorkspaceReorderArgsSchema, WorkspaceMetaSchema),
      remove: call(WorkspaceIdSchema, z.void()),
      activate: call(WorkspaceIdSchema, z.void()),
      connect: call(WorkspaceIdSchema, z.void()),
      active: call(z.void(), WorkspaceIdPrimitive.nullable()),
      testSsh: call(WorkspaceTestSshArgsSchema, WorkspaceTestSshResultSchema),
    },
    listen: {
      changed: listen(WorkspaceMetaSchema),
      removed: listen(WorkspaceIdSchema),
      attention: listen(WorkspaceIdSchema),
      connectionChanged: listen(WorkspaceConnectionChangedEventSchema),
      connectionProgress: listen(WorkspaceConnectionProgressEventSchema),
      reordered: listen(WorkspaceReorderedEventSchema),
    },
  },

  ssh: {
    call: {
      listConfigHosts: call(z.void(), z.array(SshConfigHostSchema)),
      openBrowseSession: call(
        SshBrowseConnParamsSchema,
        z.object({
          sessionId: z.guid(),
          initialPath: z.string(),
          user: z.string(),
        }),
      ),
      browseSession: call(
        SshBrowseSessionIdSchema.extend({ path: z.string() }),
        SshBrowseResultSchema,
      ),
      closeBrowseSession: call(SshBrowseSessionIdSchema, z.void()),
    },
    listen: {
      browseProgress: listen(SshBrowseProgressEventSchema),
    },
  },

  wsl: {
    call: {
      listDistros: call(z.void(), z.array(z.string())),
      openBrowseSession: call(
        z.object({ distro: z.string().min(1), progressId: z.string().optional() }),
        z.object({ sessionId: z.guid(), initialPath: z.string() }),
      ),
    },
    listen: {},
  },

  sshAuth: {
    call: {
      respond: call(SshAuthRespondArgsSchema, z.void()),
      cancel: call(SshAuthCancelArgsSchema, z.void()),
      pending: call(z.void(), z.array(SshAuthPromptSchema)),
    },
    listen: {
      prompt: listen(SshAuthPromptSchema),
      dismissed: listen(SshAuthCancelArgsSchema),
    },
  },

  task: {
    call: {
      create: call(
        z.object({
          parentId: WorkspaceIdPrimitive,
          name: z.string().trim().min(1).max(100),
          createdBy: WorkspaceTaskSchema.shape.createdBy,
        }),
        WorkspaceMetaSchema,
      ),
      remove: call(
        z.object({
          id: WorkspaceIdPrimitive,
          force: z.boolean(),
          deleteBranch: z.union([z.boolean(), z.literal("merged")]),
        }),
        z.object({ keptBranch: z.string().nullable(), deletedBranch: z.string().nullable() }),
      ),
    },
    listen: {},
  },

  tab: {
    call: {
      create: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          type: z.enum(["terminal", "agent", "editor", "editor.diff"]),
          title: z.string().optional(),
          cwd: z.string().optional(),
        }),
        TabMetaSchema,
      ),
      close: call(z.object({ id: z.guid() }), z.void()),
      switch: call(z.object({ id: z.guid() }), z.void()),
    },
    listen: {},
  },

  pty: {
    call: {
      spawn: call(
        PtyWorkspaceTabSchema.extend({
          cwd: z.string(),
          cols: PositiveIntegerSchema,
          rows: PositiveIntegerSchema,
          env: z.record(z.string(), z.string()).optional(),
          args: z.array(z.string()).optional(),
          shell: ShellChoiceSchema.optional(),
          profile: z.string().max(64).optional(),
        }),
        z.object({
          pid: IntegerSchema,
          shellPath: z.string().optional(),
          missingShell: z.string().optional(),
          followsCursor: z.boolean().optional(),
        }),
      ),
      write: call(PtyWorkspaceTabSchema.extend({ data: z.string() }), z.void()),
      resize: call(
        PtyWorkspaceTabSchema.extend({
          cols: PositiveIntegerSchema,
          rows: PositiveIntegerSchema,
        }),
        z.void(),
      ),
      ack: call(PtyWorkspaceTabSchema.extend({ bytesConsumed: IntegerSchema }), z.void()),
      kill: call(PtyWorkspaceTabSchema, z.void()),
      foregroundProcess: call(PtyWorkspaceTabSchema, z.object({ name: z.string() })),
      listShells: call(
        z.void(),
        z.object({ shells: z.array(ShellInfoSchema), systemDefault: ShellInfoSchema }),
      ),
      findShell: call(
        z.object({ program: z.string().max(1024) }),
        z.object({ path: z.string().nullable() }),
      ),
      ports: call(z.object({}), z.array(WorkspacePortsSchema)),
      forwards: call(z.object({}), z.array(WorkspaceForwardsSchema)),
      forward: call(
        z.object({ workspaceId: z.string(), port: PositiveIntegerSchema.check(z.lte(65_535)) }),
        PortForwardSchema,
      ),
      unforward: call(
        z.object({ workspaceId: z.string(), port: PositiveIntegerSchema.check(z.lte(65_535)) }),
        z.void(),
      ),
      localUrl: call(
        z.object({ workspaceId: z.string(), url: z.string().max(8192) }),
        z.object({ url: z.string() }),
      ),
    },
    listen: {
      ports: listen(WorkspacePortsSchema),
      forwards: listen(WorkspaceForwardsSchema),
      data: listen(
        PtyWorkspaceTabSchema.extend({
          chunk: z.string(),
          replay: z.boolean().optional(),
          replaySize: z.object({ cols: IntegerSchema, rows: IntegerSchema }).optional(),
          replayEnd: z.boolean().optional(),
        }),
      ),
      exit: listen(PtyWorkspaceTabSchema.extend({ code: IntegerSchema.nullable() })),
      notificationClick: listen(z.object({ workspaceId: z.string(), tabId: z.string() })),
      held: listen(PtyWorkspaceTabSchema),
      restored: listen(PtyWorkspaceTabSchema.extend({ withReplay: z.boolean() })),
      expired: listen(PtyWorkspaceTabSchema),
    },
  },
} as const satisfies Record<string, ChannelDefinition>;
