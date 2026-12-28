import { z } from "zod";
import { BugReportContextSchema } from "../../../packages/remote-protocol/src/bug-report";
import { ServerInfoSchema } from "../../../packages/remote-protocol/src/info";
import { RPC_METHODS } from "../../../packages/remote-protocol/src/rpc";
import {
  MAX_DEVICE_ALIAS,
  RemoteAccountStateSchema,
  RemoteDeviceInfoSchema,
  SignInProviderSchema,
} from "../remote/account";
import {
  BugReportDraftSchema,
  BugReportFieldsSchema,
  BugReportLocaleSchema,
  BugReportOutcomeSchema,
} from "../remote/bug-report";
import { RoomStateSchema } from "../remote/room";
import { PhonePushPolicySchema, RemoteAgentsPolicySchema } from "../types/app-state";

import { call } from "./contract-procedures";

export const remoteAccountCalls = {
  account: call(z.void(), RemoteAccountStateSchema),
  signIn: call(z.object({ provider: SignInProviderSchema }).optional(), RemoteAccountStateSchema),
  serverInfo: call(z.void(), ServerInfoSchema),
  cancelSignIn: call(z.void(), z.void()),
  signOut: call(z.void(), z.void()),
  deleteAccount: call(z.object({ password: z.string().max(1024).optional() }).optional(), z.void()),
  devices: call(z.void(), z.array(RemoteDeviceInfoSchema)),
  removeDevice: call(
    z.object({
      id: z.string().min(1).max(64),
      password: z.string().max(1024).optional(),
      keepKey: z.boolean().optional(),
    }),
    z.void(),
  ),
  setDeviceAlias: call(
    z.object({
      id: z.string().min(1).max(64),
      alias: z.string().trim().max(MAX_DEVICE_ALIAS).nullable(),
    }),
    z.void(),
  ),
  room: call(z.void(), RoomStateSchema),
  reconnect: call(z.void(), z.void()),
  peerSessions: call(
    z.object({ deviceId: z.string().min(1).max(64) }),
    RPC_METHODS["sessions.list"].result,
  ),
  allowControl: call(z.void(), z.boolean()),
  setAllowControl: call(z.object({ allowed: z.boolean() }), z.boolean()),
  allowTerminal: call(z.void(), z.boolean()),
  setAllowTerminal: call(z.object({ allowed: z.boolean() }), z.boolean()),
  agentsPolicy: call(z.void(), RemoteAgentsPolicySchema),
  setAgentsPolicy: call(z.object({ policy: RemoteAgentsPolicySchema }), RemoteAgentsPolicySchema),
  bugReportContext: call(
    z.object({ locale: BugReportLocaleSchema, includeErrors: z.boolean() }),
    BugReportContextSchema,
  ),
  bugReportDraft: call(z.object({ owner: z.string() }), BugReportFieldsSchema.nullable()),
  saveBugReportDraft: call(
    z.object({ owner: z.string(), fields: BugReportFieldsSchema }),
    z.void(),
  ),
  sendBugReport: call(BugReportDraftSchema.extend({ owner: z.string() }), BugReportOutcomeSchema),
  phonePushPolicy: call(z.void(), PhonePushPolicySchema),
  setPhonePushPolicy: call(z.object({ policy: PhonePushPolicySchema }), PhonePushPolicySchema),
  peerSessionsWatch: call(
    z.object({ deviceId: z.string().min(1).max(64) }),
    RPC_METHODS["sessions.watch"].result,
  ),
  peerSessionsUnwatch: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["sessions.unwatch"].params),
    RPC_METHODS["sessions.unwatch"].result,
  ),
  peerSessionsReorder: call(
    RPC_METHODS["sessions.reorder"].params.extend({ deviceId: z.string().min(1).max(64) }),
    RPC_METHODS["sessions.reorder"].result,
  ),
  peerSessionsMarkSeen: call(
    RPC_METHODS["sessions.markSeen"].params.extend({ deviceId: z.string().min(1).max(64) }),
    RPC_METHODS["sessions.markSeen"].result,
  ),
  peerSessionEvents: call(
    RPC_METHODS["events.read"].params
      .pick({ since: true, limit: true })
      .extend({ deviceId: z.string().min(1).max(64) }),
    RPC_METHODS["events.read"].result,
  ),
  peerChat: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.read"].params),
    RPC_METHODS["chat.read"].result,
  ),
  peerChatSend: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.send"].params),
    RPC_METHODS["chat.send"].result,
  ),
  peerChatAnswer: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.answer"].params),
    RPC_METHODS["chat.answer"].result,
  ),
  peerChatRestart: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.restart"].params),
    RPC_METHODS["chat.restart"].result,
  ),
  peerChatOriginal: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.original"].params),
    RPC_METHODS["chat.original"].result,
  ),
  peerChatClose: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.close"].params),
    RPC_METHODS["chat.close"].result,
  ),
  peerChatNew: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.new"].params),
    RPC_METHODS["chat.new"].result,
  ),
  peerChatRename: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(
        RPC_METHODS["chat.rename"].params
          .omit({ from: true })
          .extend({ title: z.string().min(1).max(200) }),
      ),
    RPC_METHODS["chat.rename"].result,
  ),
  peerChatCheckSignIn: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.checkSignIn"].params),
    RPC_METHODS["chat.checkSignIn"].result,
  ),
  peerChatWork: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.work"].params),
    RPC_METHODS["chat.work"].result,
  ),
  peerChatWorkItem: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.workItem"].params),
    RPC_METHODS["chat.workItem"].result,
  ),
  peerChatRuns: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.runs"].params),
    RPC_METHODS["chat.runs"].result,
  ),
  peerChatRun: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.run"].params),
    RPC_METHODS["chat.run"].result,
  ),
  peerChatRunRead: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.runRead"].params),
    RPC_METHODS["chat.runRead"].result,
  ),
  peerChatStopRun: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.stopRun"].params),
    RPC_METHODS["chat.stopRun"].result,
  ),
  peerChatInterrupt: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.interrupt"].params),
    RPC_METHODS["chat.interrupt"].result,
  ),
  peerChatSettings: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.settings"].params),
    RPC_METHODS["chat.settings"].result,
  ),
  peerChatConfigure: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.configure"].params),
    RPC_METHODS["chat.configure"].result,
  ),
  peerChatCommands: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(RPC_METHODS["chat.commands"].params.omit({ from: true })),
    RPC_METHODS["chat.commands"].result,
  ),
  peerChatUploadBegin: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(RPC_METHODS["chat.upload.begin"].params),
    RPC_METHODS["chat.upload.begin"].result,
  ),
  peerChatUploadChunk: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(RPC_METHODS["chat.upload.chunk"].params),
    RPC_METHODS["chat.upload.chunk"].result,
  ),
  peerChatUploadEnd: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.upload.end"].params),
    RPC_METHODS["chat.upload.end"].result,
  ),
  peerChatFileSuggestions: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(RPC_METHODS["chat.fileSuggestions"].params.omit({ from: true })),
    RPC_METHODS["chat.fileSuggestions"].result,
  ),
  peerChatCommand: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(RPC_METHODS["chat.command"].params.omit({ from: true })),
    RPC_METHODS["chat.command"].result,
  ),
  peerChatStopTask: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.stopTask"].params),
    RPC_METHODS["chat.stopTask"].result,
  ),
  peerProfiles: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(RPC_METHODS["profiles.list"].params.omit({ from: true })),
    RPC_METHODS["profiles.list"].result,
  ),
  peerProfilesUsage: call(
    z.object({ deviceId: z.string().min(1).max(64), refresh: z.boolean().optional() }),
    RPC_METHODS["profiles.usage"].result,
  ),
  peerFoldersList: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["folders.list"].params),
    RPC_METHODS["folders.list"].result,
  ),
  peerWorkspaceCreate: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["workspace.create"].params),
    RPC_METHODS["workspace.create"].result,
  ),
  peerWorkspaceEdit: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["workspace.edit"].params),
    RPC_METHODS["workspace.edit"].result,
  ),
  peerChatConfig: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.config"].params),
    RPC_METHODS["chat.config"].result,
  ),
  peerChatMcp: call(
    z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.mcp"].params),
    RPC_METHODS["chat.mcp"].result,
  ),
  peerChatProfile: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(RPC_METHODS["chat.profile"].params.omit({ from: true })),
    RPC_METHODS["chat.profile"].result,
  ),
  peerChatInstructions: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(RPC_METHODS["chat.instructions"].params.omit({ from: true })),
    RPC_METHODS["chat.instructions"].result,
  ),
  peerChatInstructionsSet: call(
    z
      .object({ deviceId: z.string().min(1).max(64) })
      .merge(RPC_METHODS["chat.instructions.set"].params.omit({ from: true })),
    RPC_METHODS["chat.instructions.set"].result,
  ),
  peerChatTool: call(
    RPC_METHODS["chat.tool"].params.omit({ from: true, cli: true }).extend({
      deviceId: z.string().min(1).max(64),
      runId: z.string().max(200),
    }),
    RPC_METHODS["chat.tool"].result,
  ),
} as const;
