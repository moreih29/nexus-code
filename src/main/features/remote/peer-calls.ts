import { ipcContract } from "../../../shared/ipc/contract";
import { ipcErr, ipcOk } from "../../../shared/ipc/result";
import { validateArgs } from "../../infra/ipc-router/index";
import type { CallContext } from "../../infra/ipc-router/router-state";
import type { CliServices } from "../cli/context";
import type { ChatWatches } from "./chat-watches";
import type { FileGrants } from "./file-grants";
import type { PeerFileGrants } from "./peer-file-grants";
import type { PeerFileReads } from "./peer-file-reads";
import { askPeer } from "./remote-support";
import type { TerminalWatches } from "./terminal-watches";

const c = ipcContract.remote.call;

import type { RemoteRoom } from "./room";
import { sourcesChanged } from "./serving/file-links";

export interface PeerCallDeps {
  inRoom: () => RemoteRoom;
  peerFiles: PeerFileReads;
  peerGrants: PeerFileGrants;
  watches: ChatWatches;
  terminalWatches: TerminalWatches;
  fileGrants: FileGrants;
  services: () => CliServices | null;
  hasRoom: () => boolean;
}

export function peerCalls({
  inRoom,
  peerFiles,
  peerGrants,
  watches,
  terminalWatches,
  fileGrants,
  services: currentServices,
  hasRoom,
}: PeerCallDeps) {
  return {
    peerSessions: (args: unknown) => {
      const { deviceId } = validateArgs(c.peerSessions.args, args);
      return askPeer(() => inRoom().request(deviceId, "sessions.list", {}));
    },
    peerSessionsWatch: (args: unknown) => {
      const { deviceId } = validateArgs(c.peerSessionsWatch.args, args);
      return askPeer(() => inRoom().request(deviceId, "sessions.watch", {}));
    },
    peerSessionsUnwatch: (args: unknown) => {
      const { deviceId, watchId } = validateArgs(c.peerSessionsUnwatch.args, args);
      return askPeer(() => inRoom().request(deviceId, "sessions.unwatch", { watchId }));
    },
    peerSessionsReorder: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerSessionsReorder.args, args);
      return askPeer(() => inRoom().request(deviceId, "sessions.reorder", params));
    },
    peerSessionsMarkSeen: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerSessionsMarkSeen.args, args);
      return askPeer(() => inRoom().request(deviceId, "sessions.markSeen", params));
    },
    peerSessionEvents: (args: unknown) => {
      const { deviceId, since, limit } = validateArgs(c.peerSessionEvents.args, args);
      return askPeer(() => inRoom().request(deviceId, "events.read", { since, limit }));
    },
    chatChanged: async (args: unknown) => {
      const { watchId, change } = validateArgs(c.chatChanged.args, args);
      await watches.changed(watchId, change);
      return ipcOk(undefined);
    },
    chatWatchEnded: async (args: unknown) => {
      watches.ended(validateArgs(c.chatWatchEnded.args, args).watchId);
      return ipcOk(undefined);
    },
    chatSourcesChanged: async (args: unknown) => {
      const { workspaceId, tabId } = validateArgs(c.chatSourcesChanged.args, args);
      const services = currentServices();
      if (services) await sourcesChanged(services, fileGrants, workspaceId, tabId);
      return ipcOk(undefined);
    },
    terminalChanged: async (args: unknown) => {
      const { watchId, change } = validateArgs(c.terminalChanged.args, args);
      await terminalWatches.changed(watchId, change);
      return ipcOk(undefined);
    },
    terminalWatchEnded: async (args: unknown) => {
      terminalWatches.ended(validateArgs(c.terminalWatchEnded.args, args).watchId);
      return ipcOk(undefined);
    },
    peerChatWatch: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatWatch.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.watch", params));
    },
    peerChatUnwatch: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatUnwatch.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.unwatch", params));
    },
    peerChat: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChat.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.read", params));
    },
    peerChatSend: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatSend.args, args);
      if (!hasRoom()) return ipcErr("send-rejected", "not in the room");
      return askPeer(() => inRoom().request(deviceId, "chat.send", params), true);
    },
    peerChatAnswer: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatAnswer.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.answer", params));
    },
    peerChatRestart: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatRestart.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.restart", params));
    },
    peerChatOriginal: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatOriginal.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.original", params));
    },
    peerChatClose: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatClose.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.close", params));
    },
    peerChatNew: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatNew.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.new", params));
    },
    peerChatRename: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatRename.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.rename", params));
    },
    peerChatCheckSignIn: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatCheckSignIn.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.checkSignIn", params));
    },
    peerChatWork: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatWork.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.work", params));
    },
    peerChatWorkItem: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatWorkItem.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.workItem", params));
    },
    peerChatRuns: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatRuns.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.runs", params));
    },
    peerChatRun: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatRun.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.run", params));
    },
    peerChatRunRead: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatRunRead.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.runRead", params));
    },
    peerChatStopRun: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatStopRun.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.stopRun", params));
    },
    peerChatInterrupt: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatInterrupt.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.interrupt", params));
    },
    peerChatSettings: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatSettings.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.settings", params));
    },
    peerChatConfigure: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatConfigure.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.configure", params));
    },
    peerChatCommands: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatCommands.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.commands", params));
    },
    peerChatUploadBegin: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatUploadBegin.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.upload.begin", params));
    },
    peerChatUploadChunk: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatUploadChunk.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.upload.chunk", params));
    },
    peerChatUploadEnd: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatUploadEnd.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.upload.end", params));
    },
    peerChatFileSuggestions: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatFileSuggestions.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.fileSuggestions", params));
    },
    peerChatCommand: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatCommand.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.command", params));
    },
    peerChatStopTask: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatStopTask.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.stopTask", params));
    },
    peerChatTool: (args: unknown, ctx?: CallContext) => {
      const { deviceId, ...params } = validateArgs(c.peerChatTool.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.tool", params, undefined, ctx?.signal));
    },
    peerChatImage: (args: unknown, ctx?: CallContext) => {
      const { deviceId, ...params } = validateArgs(c.peerChatImage.args, args);
      return askPeer(() =>
        inRoom().request(deviceId, "chat.image", params, undefined, ctx?.signal),
      );
    },
    peerFilesRead: (args: unknown, ctx?: CallContext) => {
      const { deviceId, workspaceId, path, as, offset, length, maxBytes, maxEdge, probe } =
        validateArgs(c.peerFilesRead.args, args);
      return askPeer(() =>
        peerFiles.read(
          { deviceId, workspaceId },
          path,
          { as, offset, length, maxBytes, maxEdge },
          ctx?.signal,
          probe === true,
        ),
      );
    },
    peerFilesResolve: (args: unknown, ctx?: CallContext) => {
      const { deviceId, workspaceId, tabId, links } = validateArgs(c.peerFilesResolve.args, args);
      return askPeer(async () => ({
        found: await peerGrants.resolve({ deviceId, workspaceId }, tabId, links, ctx?.signal),
      }));
    },
    peerFilesGrant: (args: unknown, ctx?: CallContext) => {
      const { deviceId, workspaceId, tabId, href, source, purpose } = validateArgs(
        c.peerFilesGrant.args,
        args,
      );
      return askPeer(() =>
        peerGrants.grant({ deviceId, workspaceId }, tabId, { href, source }, purpose, ctx?.signal),
      );
    },
    peerFilesReadBytes: (args: unknown, ctx?: CallContext) => {
      const { deviceId, workspaceId, path, offset, length, whole, requireVersion } = validateArgs(
        c.peerFilesReadBytes.args,
        args,
      );
      return askPeer(() =>
        peerFiles.readBytes(
          { deviceId, workspaceId },
          path,
          offset,
          length,
          whole === true && offset === 0,
          requireVersion,
          ctx?.signal,
        ),
      );
    },
    peerHistory: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerHistory.args, args);
      return askPeer(() => inRoom().request(deviceId, "history.list", params));
    },
    peerChatResume: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatResume.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.resume", params));
    },
    peerChatRewindPreview: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatRewindPreview.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.rewindPreview", params));
    },
    peerChatRewind: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatRewind.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.rewind", params));
    },
    peerChatFork: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatFork.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.fork", params));
    },
    peerChatUnqueue: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatUnqueue.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.unqueue", params), true);
    },
    peerChatWithdraw: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatWithdraw.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.withdraw", params), true);
    },
    peerChatHurry: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatHurry.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.hurry", params));
    },
    peerChatBackground: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatBackground.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.background", params));
    },
    peerChatRemoteControl: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatRemoteControl.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.remoteControl", params));
    },
    peerProfiles: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerProfiles.args, args);
      return askPeer(() => inRoom().request(deviceId, "profiles.list", params));
    },
    peerProfilesUsage: (args: unknown, ctx?: CallContext) => {
      const { deviceId, ...params } = validateArgs(c.peerProfilesUsage.args, args);
      return askPeer(() =>
        inRoom().request(deviceId, "profiles.usage", params, undefined, ctx?.signal),
      );
    },
    peerFoldersList: (args: unknown, ctx?: CallContext) => {
      const { deviceId, ...params } = validateArgs(c.peerFoldersList.args, args);
      return askPeer(() =>
        inRoom().request(deviceId, "folders.list", params, undefined, ctx?.signal),
      );
    },
    peerWorkspaceCreate: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerWorkspaceCreate.args, args);
      return askPeer(() => inRoom().request(deviceId, "workspace.create", params));
    },
    peerWorkspaceEdit: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerWorkspaceEdit.args, args);
      return askPeer(() => inRoom().request(deviceId, "workspace.edit", params));
    },
    peerChatConfig: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatConfig.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.config", params));
    },
    peerChatMcp: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatMcp.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.mcp", params));
    },
    peerChatProfile: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatProfile.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.profile", params));
    },
    peerChatInstructions: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatInstructions.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.instructions", params));
    },
    peerChatInstructionsSet: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatInstructionsSet.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.instructions.set", params));
    },
    peerChatAttach: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerChatAttach.args, args);
      return askPeer(() => inRoom().request(deviceId, "chat.attach", params));
    },
    peerTerminal: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminal.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.read", params));
    },
    peerTerminalWatch: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalWatch.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.watch", params));
    },
    peerTerminalOlder: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalOlder.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.older", params));
    },
    peerTerminalUnwatch: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalUnwatch.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.unwatch", params));
    },
    peerTerminalInput: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalInput.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.input", params));
    },
    peerTerminalResize: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalResize.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.resize", params));
    },
    peerTerminalOpen: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalOpen.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.open", params));
    },
    peerTerminalShells: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalShells.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.shells", params));
    },
    peerTerminalRename: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalRename.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.rename", params));
    },
    peerTerminalClose: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalClose.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.close", params));
    },
    peerTerminalAnswer: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerTerminalAnswer.args, args);
      return askPeer(() => inRoom().request(deviceId, "terminal.answer", params));
    },
    peerConsentAnswer: (args: unknown) => {
      const { deviceId, ...params } = validateArgs(c.peerConsentAnswer.args, args);
      return askPeer(() => inRoom().request(deviceId, "consent.answer", params));
    },
  };
}
