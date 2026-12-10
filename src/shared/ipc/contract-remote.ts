import { z } from "zod";
import {
  ChatUpdateSchema,
  RPC_METHODS,
  SessionsUpdateSchema,
  TerminalUpdateSchema,
} from "../../../packages/remote-protocol/src/rpc";
import {
  NonnegativeIntegerSchema,
  PositiveIntegerSchema,
} from "../../../packages/remote-protocol/src/validation";
import { READ_RANGE_MAX_BYTES } from "../fs/defaults";
import { AccountKeyStateSchema, RemoteAccountStateSchema } from "../remote/account";
import { PairingStateSchema } from "../remote/pairing";
import { RoomStateSchema } from "../remote/room";
import {
  SetVoiceTermsArgsSchema,
  TranscribeResultSchema,
  TranscriptionSchema,
  VoiceAudioArgsSchema,
  VoiceEventSchema,
  VoiceStartArgsSchema,
  VoiceStartResultSchema,
  VoiceTermsSchema,
  VoiceTranscribeArgsSchema,
  VoiceUsageSchema,
} from "../remote/voice";
import { RecordDictationArgsSchema, VoiceCollectStatusSchema } from "../remote/voice-collect";

import { type ChannelDefinition, call, listen } from "./contract-procedures";
import { remoteAccountCalls } from "./contract-remote-calls";
import { PeerNoteReadSchema } from "./contract-schemas";

export const remoteContracts = {
  remote: {
    call: {
      ...remoteAccountCalls,
      peerChatImage: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.image"].params.omit({ from: true })),
        RPC_METHODS["chat.image"].result,
      ),
      peerFilesList: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["files.list"].params),
        RPC_METHODS["files.list"].result,
      ),
      peerFilesFind: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["files.find"].params),
        RPC_METHODS["files.find"].result,
      ),
      peerFilesSearch: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["files.search"].params),
        RPC_METHODS["files.search"].result,
      ),
      peerSystemStats: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["system.stats"].params),
        RPC_METHODS["system.stats"].result,
      ),
      peerFilesRead: call(
        z
          .object({ deviceId: z.string().min(1).max(64), probe: z.literal(true).optional() })
          .merge(RPC_METHODS["files.read"].params),
        RPC_METHODS["files.read"].result,
      ),
      peerFilesResolve: call(
        z.object({
          deviceId: z.string().min(1).max(64),
          workspaceId: RPC_METHODS["files.resolve"].params.shape.workspaceId,
          tabId: RPC_METHODS["files.resolve"].params.shape.tabId,
          links: RPC_METHODS["files.resolve"].params.shape.links,
        }),
        RPC_METHODS["files.resolve"].result,
      ),
      peerFilesGrant: call(
        z.object({
          deviceId: z.string().min(1).max(64),
          workspaceId: RPC_METHODS["files.grant"].params.shape.workspaceId,
          tabId: RPC_METHODS["files.grant"].params.shape.tabId,
          href: RPC_METHODS["files.grant"].params.shape.href,
          source: RPC_METHODS["files.grant"].params.shape.source,
          purpose: RPC_METHODS["files.grant"].params.shape.purpose,
        }),
        z.object({ path: z.string() }),
      ),
      peerFilesReadBytes: call(
        z.object({
          deviceId: z.string().min(1).max(64),
          workspaceId: z.string(),
          path: z.string().min(1).max(4096),
          offset: NonnegativeIntegerSchema.check(
            z.lte(Number.MAX_SAFE_INTEGER - READ_RANGE_MAX_BYTES),
          ),
          length: PositiveIntegerSchema.check(z.lte(READ_RANGE_MAX_BYTES)),
          whole: z.literal(true).optional(),
          requireVersion: z.string().min(1).max(128).optional(),
        }),
        z.object({
          parts: z.array(z.string()),
          size: NonnegativeIntegerSchema,
          version: z.string().optional(),
        }),
      ),
      peerGitStatus: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["git.status"].params),
        RPC_METHODS["git.status"].result,
      ),
      peerGitDiff: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["git.diff"].params),
        RPC_METHODS["git.diff"].result,
      ),
      peerGitLog: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["git.log"].params),
        RPC_METHODS["git.log"].result,
      ),
      peerGitShow: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["git.show"].params),
        RPC_METHODS["git.show"].result,
      ),
      peerNotesList: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["notes.list"].params.omit({ from: true })),
        RPC_METHODS["notes.list"].result,
      ),
      peerNotesRead: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(
          RPC_METHODS["notes.read"].params.omit({
            from: true,
            transcriptOnly: true,
            withoutTranscript: true,
          }),
        ),
        PeerNoteReadSchema,
      ),
      peerHistory: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["history.list"].params.omit({ from: true })),
        RPC_METHODS["history.list"].result,
      ),
      peerChatResume: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.resume"].params.omit({ from: true })),
        RPC_METHODS["chat.resume"].result,
      ),
      peerChatRewindPreview: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.rewindPreview"].params.omit({ from: true })),
        RPC_METHODS["chat.rewindPreview"].result,
      ),
      peerChatRewind: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.rewind"].params.omit({ from: true })),
        RPC_METHODS["chat.rewind"].result,
      ),
      peerChatFork: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.fork"].params.omit({ from: true })),
        RPC_METHODS["chat.fork"].result,
      ),
      peerChatUnqueue: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.unqueue"].params.omit({ from: true })),
        RPC_METHODS["chat.unqueue"].result,
      ),
      peerChatWithdraw: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.withdraw"].params.omit({ from: true })),
        RPC_METHODS["chat.withdraw"].result,
      ),
      peerChatHurry: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.hurry"].params),
        RPC_METHODS["chat.hurry"].result,
      ),
      peerChatBackground: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.background"].params),
        RPC_METHODS["chat.background"].result,
      ),
      peerChatRemoteControl: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.remoteControl"].params.omit({ from: true })),
        RPC_METHODS["chat.remoteControl"].result,
      ),
      peerChatAttach: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["chat.attach"].params.omit({ from: true })),
        RPC_METHODS["chat.attach"].result,
      ),
      chatChanged: call(
        z.object({
          watchId: z.string(),
          change: ChatUpdateSchema.omit({ watchId: true, rev: true }),
        }),
        z.void(),
      ),
      chatWatchEnded: call(z.object({ watchId: z.string() }), z.void()),
      chatSourcesChanged: call(
        z.object({ workspaceId: z.string().min(1), tabId: z.string().min(1) }),
        z.void(),
      ),
      terminalChanged: call(
        z.object({
          watchId: z.string(),
          change: TerminalUpdateSchema.omit({ watchId: true, rev: true }),
        }),
        z.void(),
      ),
      terminalWatchEnded: call(z.object({ watchId: z.string() }), z.void()),
      peerChatWatch: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.watch"].params),
        RPC_METHODS["chat.watch"].result,
      ),
      peerChatUnwatch: call(
        z.object({ deviceId: z.string().min(1).max(64) }).merge(RPC_METHODS["chat.unwatch"].params),
        RPC_METHODS["chat.unwatch"].result,
      ),
      peerTerminal: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["terminal.read"].params),
        RPC_METHODS["terminal.read"].result,
      ),
      peerTerminalWatch: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["terminal.watch"].params),
        RPC_METHODS["terminal.watch"].result,
      ),
      peerTerminalUnwatch: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["terminal.unwatch"].params),
        RPC_METHODS["terminal.unwatch"].result,
      ),
      peerTerminalInput: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["terminal.input"].params),
        RPC_METHODS["terminal.input"].result,
      ),
      peerTerminalResize: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["terminal.resize"].params),
        RPC_METHODS["terminal.resize"].result,
      ),
      peerTerminalOpen: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["terminal.open"].params),
        RPC_METHODS["terminal.open"].result,
      ),
      peerTerminalShells: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["terminal.shells"].params.omit({ from: true })),
        RPC_METHODS["terminal.shells"].result,
      ),
      peerTerminalRename: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(
            RPC_METHODS["terminal.rename"].params
              .omit({ from: true })
              .extend({ title: z.string().min(1).max(200) }),
          ),
        RPC_METHODS["terminal.rename"].result,
      ),
      peerTerminalClose: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["terminal.close"].params),
        RPC_METHODS["terminal.close"].result,
      ),
      peerTerminalAnswer: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["terminal.answer"].params),
        RPC_METHODS["terminal.answer"].result,
      ),
      peerConsentAnswer: call(
        z
          .object({ deviceId: z.string().min(1).max(64) })
          .merge(RPC_METHODS["consent.answer"].params),
        RPC_METHODS["consent.answer"].result,
      ),
      key: call(z.void(), AccountKeyStateSchema),
      refreshKey: call(z.void(), AccountKeyStateSchema),
      createKey: call(z.object({ password: z.string().max(1024) }), AccountKeyStateSchema),
      unlockKey: call(z.object({ password: z.string().max(1024) }), AccountKeyStateSchema),
      changePassword: call(
        z.object({ current: z.string().max(1024), next: z.string().max(1024) }),
        AccountKeyStateSchema,
      ),
      resetKey: call(z.object({ password: z.string().max(1024) }), AccountKeyStateSchema),
      cancelReset: call(z.object({ password: z.string().max(1024) }), AccountKeyStateSchema),
      pairing: call(z.void(), PairingStateSchema),
      pairStart: call(z.void(), PairingStateSchema),
      pairStop: call(z.void(), PairingStateSchema),
      pairAnswer: call(z.object({ allow: z.boolean() }), PairingStateSchema),
      voiceStart: call(VoiceStartArgsSchema, VoiceStartResultSchema),
      voiceAudio: call(VoiceAudioArgsSchema, z.void()),
      voiceStop: call(z.object({ id: z.string() }), z.void()),
      voiceCancel: call(z.object({ id: z.string() }), z.void()),
      voiceUsage: call(z.void(), VoiceUsageSchema),
      voiceTerms: call(z.void(), VoiceTermsSchema),
      setVoiceTerms: call(SetVoiceTermsArgsSchema, VoiceTermsSchema),
      recordDictation: call(RecordDictationArgsSchema, z.void()),
      voiceCollectStatus: call(z.void(), VoiceCollectStatusSchema),
      collectVoiceTerms: call(z.void(), VoiceCollectStatusSchema),
      forgetDictations: call(z.void(), z.void()),
      voiceTranscribe: call(VoiceTranscribeArgsSchema, TranscribeResultSchema),
      voiceTranscription: call(z.object({ id: z.string().min(1) }), TranscriptionSchema),
      voiceTranscriptionDrop: call(z.object({ id: z.string().min(1) }), z.void()),
      voiceMicrophone: call(z.void(), z.enum(["granted", "denied"])),
      openMicrophoneSettings: call(z.void(), z.void()),
    },
    listen: {
      accountChanged: listen(RemoteAccountStateSchema),
      keyChanged: listen(AccountKeyStateSchema),
      pairChanged: listen(PairingStateSchema),
      roomChanged: listen(RoomStateSchema),
      peerChatUpdate: listen(z.object({ deviceId: z.string(), update: ChatUpdateSchema })),
      peerTerminalUpdate: listen(z.object({ deviceId: z.string(), update: TerminalUpdateSchema })),
      peerSessionsUpdate: listen(z.object({ deviceId: z.string(), update: SessionsUpdateSchema })),
      voiceEvent: listen(VoiceEventSchema),
    },
  },
} as const satisfies Record<string, ChannelDefinition>;
