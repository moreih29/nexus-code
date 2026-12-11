import { shell } from "electron";
import { MAX_TRANSCRIBE_BYTES } from "../../../../packages/remote-protocol/src/voice";
import { ipcContract } from "../../../shared/ipc/contract";
import { ipcOk } from "../../../shared/ipc/result";
import { createLogger } from "../../../shared/log/main";
import type { RoomState } from "../../../shared/remote/room";
import { validateArgs } from "../../infra/ipc-router/index";
import type { Keychain } from "../keychain/gate";
import type { VoiceTermCollector } from "../voice-terms/collector";
import type { RemoteAccount } from "./account";
import type { AccountKeys } from "./account-keys";
import type { BugReportDrafts } from "./bug-report-drafts";
import type { BugReports } from "./bug-reports";
import type { Pairing } from "./pairing";
import type { PeerFileReads } from "./peer-file-reads";
import type { PhonePush } from "./phone-push";
import {
  ask,
  keyFlow,
  MICROPHONE_SETTINGS,
  microphoneAccess,
  type RemoteChannelOptions,
} from "./remote-support";
import type { VoiceSessions } from "./voice";

const log = createLogger("remote-index");

const c = ipcContract.remote.call;

export interface AccountCallDeps {
  options: RemoteChannelOptions;
  keychain: Keychain;
  restored: () => Promise<void>;
  account: RemoteAccount;
  accountKeys: AccountKeys;
  accountOwner: () => string | null;
  bugReports: BugReports;
  reportDrafts: BugReportDrafts;
  push: PhonePush;
  pairing: Pairing;
  voice: VoiceSessions;
  noteVoice: VoiceSessions;
  sessionOf: (id: string) => VoiceSessions;
  peerFiles: PeerFileReads;
  roomState: () => RoomState;
  announce: () => void;
  collector: VoiceTermCollector | null;
}

export function accountCalls({
  options,
  keychain,
  restored,
  account,
  accountKeys,
  accountOwner,
  bugReports,
  reportDrafts,
  push,
  pairing,
  voice,
  noteVoice,
  sessionOf,
  peerFiles,
  roomState,
  announce,
  collector,
}: AccountCallDeps) {
  return {
    account: async () => ipcOk(account.state()),
    signIn: async (args: unknown) => {
      const provider = validateArgs(c.signIn.args, args)?.provider;
      if (!(await keychain.unlock())) return ipcOk(account.state());
      await restored();
      return ipcOk(await account.signIn(provider));
    },
    serverInfo: () =>
      ask(async () => {
        const info = await account.info();
        push.serverInfo(info);
        return info;
      }),
    cancelSignIn: async () => {
      account.cancelSignIn();
      return ipcOk(undefined);
    },
    signOut: async () => {
      await account.signOut();
      return ipcOk(undefined);
    },
    deleteAccount: (args: unknown) => {
      const password = validateArgs(c.deleteAccount.args, args)?.password;
      return keyFlow(() =>
        ask(async () => {
          const headers = password !== undefined ? await accountKeys.proofHeaders(password) : null;
          await account.deleteAccount(headers ?? undefined);
        }),
      ).then((result) => (result.ok ? result.value : result));
    },
    devices: () => ask(() => account.devices()),
    setDeviceAlias: (args: unknown) => {
      const { id, alias } = validateArgs(c.setDeviceAlias.args, args);
      return ask(() => account.setDeviceAlias(id, alias));
    },
    removeDevice: (args: unknown) => {
      const { id, password, keepKey } = validateArgs(c.removeDevice.args, args);
      const self = account.state();
      if (self.status === "signed-in" && self.device.id === id) {
        return ask(() => account.removeDevice(id));
      }
      return keyFlow(() =>
        ask(async () => {
          await accountKeys.removeDevices([id], password, { keepKey });
          peerFiles.invalidateDevice(id);
          push.deviceRemoved(id);
        }),
      ).then((result) => (result.ok ? result.value : result));
    },
    room: async () => ipcOk(roomState()),
    allowControl: async () => ipcOk(options.allowControl.get()),
    setAllowControl: async (args: unknown) => {
      const { allowed } = validateArgs(c.setAllowControl.args, args);
      options.allowControl.set(allowed);
      push.controlsChanged();
      announce();
      if (!allowed)
        void options
          .services()
          ?.ui("chat.dropHeld", {})
          .catch(() => {});
      return ipcOk(allowed);
    },
    allowTerminal: async () => ipcOk(options.allowTerminal.get()),
    setAllowTerminal: async (args: unknown) => {
      const { allowed } = validateArgs(c.setAllowTerminal.args, args);
      options.allowTerminal.set(allowed);
      push.controlsChanged();
      announce();
      return ipcOk(allowed);
    },
    agentsPolicy: async () => ipcOk(options.agents.get()),
    setAgentsPolicy: async (args: unknown) => {
      const { policy } = validateArgs(c.setAgentsPolicy.args, args);
      options.agents.set(policy);
      announce();
      if (policy === "deny") {
        void options
          .services()
          ?.ui("chat.dropHeld", { agentsOnly: true })
          .catch(() => {});
      }
      return ipcOk(policy);
    },
    bugReportContext: async (args: unknown) => {
      const { locale, includeErrors } = validateArgs(c.bugReportContext.args, args);
      return ipcOk(bugReports.context(locale, includeErrors));
    },
    bugReportDraft: async (args: unknown) => {
      const { owner } = validateArgs(c.bugReportDraft.args, args);
      return ipcOk(await reportDrafts.read(owner));
    },
    saveBugReportDraft: async (args: unknown) => {
      const { owner, fields } = validateArgs(c.saveBugReportDraft.args, args);
      await reportDrafts.write(owner, fields);
      return ipcOk(undefined);
    },
    sendBugReport: async (args: unknown) => {
      const { owner, ...draft } = validateArgs(c.sendBugReport.args, args);
      const id = await reportDrafts.idFor(owner, draft).catch(() => undefined);
      if (accountOwner() !== owner) {
        return ipcOk({ status: "failed" as const, failure: "signed-out" as const });
      }
      const outcome = await bugReports.send(draft, id);
      if (outcome.status === "sent" && id) {
        await reportDrafts
          .sent(owner, id)
          .catch(() => log.warn("Sent bug report draft could not be cleaned up"));
      }
      return ipcOk(outcome);
    },
    phonePushPolicy: async () => ipcOk(options.phonePush.get()),
    setPhonePushPolicy: async (args: unknown) => {
      const { policy } = validateArgs(c.setPhonePushPolicy.args, args);
      options.phonePush.set(policy);
      push.policyChanged();
      return ipcOk(policy);
    },
    key: async () => ipcOk(accountKeys.state()),
    refreshKey: () => keyFlow(() => accountKeys.refresh()),
    createKey: (args: unknown) => {
      const { password } = validateArgs(c.createKey.args, args);
      return keyFlow(() => accountKeys.create(password));
    },
    unlockKey: (args: unknown) => {
      const { password } = validateArgs(c.unlockKey.args, args);
      return keyFlow(() => accountKeys.unlock(password));
    },
    changePassword: (args: unknown) => {
      const { current, next } = validateArgs(c.changePassword.args, args);
      return keyFlow(() => accountKeys.changePassword(current, next));
    },
    resetKey: (args: unknown) => {
      const { password } = validateArgs(c.resetKey.args, args);
      return keyFlow(() => accountKeys.reset(password));
    },
    cancelReset: (args: unknown) => {
      const { password } = validateArgs(c.cancelReset.args, args);
      return keyFlow(() => accountKeys.cancelReset(password));
    },
    pairing: async () => ipcOk(pairing.current()),
    pairStart: async () => ipcOk(await pairing.start()),
    pairStop: async () => ipcOk(pairing.stop()),
    pairAnswer: async (args: unknown) => {
      const { allow } = validateArgs(c.pairAnswer.args, args);
      return ipcOk(await pairing.answer(allow));
    },
    voiceStart: async (args: unknown) => {
      const { language, purpose } = validateArgs(c.voiceStart.args, args);
      return ipcOk(await (purpose === "note" ? noteVoice : voice).start(language));
    },
    voiceAudio: async (args: unknown) => {
      const { id, audio } = validateArgs(c.voiceAudio.args, args);
      sessionOf(id).audio(id, audio);
      return ipcOk(undefined);
    },
    voiceStop: async (args: unknown) => {
      const { id } = validateArgs(c.voiceStop.args, args);
      sessionOf(id).stop(id);
      return ipcOk(undefined);
    },
    voiceCancel: async (args: unknown) => {
      const { id } = validateArgs(c.voiceCancel.args, args);
      sessionOf(id).cancel(id);
      return ipcOk(undefined);
    },
    voiceUsage: () => ask(() => voice.usage()),
    voiceTerms: () => ask(() => voice.terms()),
    setVoiceTerms: (args: unknown) => {
      const list = validateArgs(c.setVoiceTerms.args, args);
      return ask(() => voice.setTerms(list));
    },
    recordDictation: async (args: unknown) => {
      const { heard, sent } = validateArgs(c.recordDictation.args, args);
      await collector?.record(heard, sent).catch(() => {});
      return ipcOk(undefined);
    },
    voiceCollectStatus: async () =>
      collector ? ipcOk(await collector.status()) : ipcOk({ running: false, pending: 0 }),
    collectVoiceTerms: async () =>
      collector ? ipcOk(await collector.run()) : ipcOk({ running: false, pending: 0 }),
    forgetDictations: async () => {
      await collector?.forget();
      return ipcOk(undefined);
    },
    voiceTranscribe: async (args: unknown) => {
      const { workspaceId, noteId, file, token, language } = validateArgs(
        c.voiceTranscribe.args,
        args,
      );
      let bytes: Uint8Array;
      try {
        if (!options.noteFile) throw new Error("no notes");
        bytes = await options.noteFile(workspaceId, noteId, file);
      } catch (error) {
        return ipcOk({
          status: "failed" as const,
          reason: "missing" as const,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      if (bytes.byteLength > MAX_TRANSCRIBE_BYTES) {
        return ipcOk({
          status: "failed" as const,
          reason: "too-big" as const,
          message: `${bytes.byteLength} bytes`,
        });
      }
      const type = file.endsWith(".ogg") ? "audio/ogg" : "audio/webm";
      return ipcOk(await noteVoice.transcribe(bytes, type, token, language));
    },
    voiceTranscription: (args: unknown) => {
      const { id } = validateArgs(c.voiceTranscription.args, args);
      return ask(() => noteVoice.transcription(id));
    },
    voiceTranscriptionDrop: (args: unknown) => {
      const { id } = validateArgs(c.voiceTranscriptionDrop.args, args);
      return ask(() => noteVoice.dropTranscription(id));
    },
    voiceMicrophone: async () => ipcOk(await microphoneAccess()),
    openMicrophoneSettings: async () => {
      const url = MICROPHONE_SETTINGS[process.platform];
      if (url) await shell.openExternal(url);
      return ipcOk(undefined);
    },
  };
}
