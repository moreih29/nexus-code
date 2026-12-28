import { RpcErrorCode, type RpcParams } from "../../../../packages/remote-protocol/src";
import { shortId } from "../../../shared/util/short-id";
import { answerConsent } from "./consents";
import { listFolders } from "./folders";
import { gitDiff, gitLog, gitShow, gitStatus } from "./git";
import { addTakeAudio, deleteNote } from "./note-intake";
import { attachToNote, listNotes } from "./notes";
import { RpcFailure } from "./room";
import type { Route } from "./serve-routes";
import {
  backgroundChatTool,
  closeChat,
  forkChat,
  listProfiles,
  newChat,
  renameChat,
  resumeChat,
  rewindChat,
  setChatRemoteControl,
  stopChatRun,
  stopChatTask,
  workChatConfig,
  workChatMcp,
} from "./serving/chat";
import {
  changeChatProfile,
  chatCommands,
  chatFileSuggestions,
  chatSettings,
  checkChatSignIn,
  configureChat,
  interruptChat,
  restartChat,
  runChatCommand,
} from "./serving/chat-config";
import {
  chatOriginal,
  chatPanel,
  chatRun,
  chatRuns,
  chatTool,
  listHistory,
  peekChat,
  previewChatRewind,
  readChat,
  readChatRun,
  readEvents,
} from "./serving/chat-details";
import {
  answerChat,
  attachToChat,
  beginUpload,
  chatImage,
  editHeldChat,
  hurryChat,
  sendChat,
  unqueueChat,
  withdrawChat,
} from "./serving/chat-send";
import { chatWork, chatWorkItem } from "./serving/chat-work";
import { unavailable, workspaceOf } from "./serving/common";
import { serveFileGrant, serveFileResolve } from "./serving/file-links";
import { serveFileDestination, serveFileRead, serveFileSearch } from "./serving/files";
import { readTerminal } from "./serving/terminal";
import { createWorkspace, editWorkspace } from "./serving/workspaces";
import {
  answerTerminal,
  closeTerminal,
  inputTerminal,
  openTerminal,
  renameTerminal,
  resizeTerminal,
  terminalShells,
} from "./terminal-control";
import { waitOnChat, waitOnTerminalFor } from "./waits";

export async function routeMore(route: Route) {
  const {
    s,
    request,
    from,
    watches,
    controls,
    relay,
    openedBy,
    expectedMode,
    attachments,
    uploads,
    fileWrites,
    photoQuota,
    noteIntake,
    searching,
    by,
    checkCurrent,
    params,
  } = route;
  switch (request.method) {
    case "notes.list":
    case "notes.create":
    case "notes.recording.add":
    case "notes.recording.audio":
    case "notes.delete":
    case "notes.attach": {
      const notes = watches.notes;
      if (!notes) {
        throw new RpcFailure(RpcErrorCode.MethodNotFound, `${request.method} is not served yet`);
      }
      const { workspaceId } = request.params as { workspaceId: string };
      if (!workspaceOf(s, workspaceId)) {
        throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace", { missing: "workspace" });
      }
      if (request.method === "notes.list") {
        return listNotes(notes, request.params as RpcParams<"notes.list">);
      }
      if (request.method === "notes.create") {
        return noteIntake.create(notes, from, request.params as RpcParams<"notes.create">);
      }
      if (request.method === "notes.recording.add") {
        return noteIntake.addRecording(
          notes,
          from,
          watches.deviceName?.(from),
          request.params as RpcParams<"notes.recording.add">,
        );
      }
      if (request.method === "notes.recording.audio") {
        return addTakeAudio(notes, request.params as RpcParams<"notes.recording.audio">);
      }
      if (request.method === "notes.delete") {
        return deleteNote(notes, request.params as RpcParams<"notes.delete">);
      }
      photoQuota.take(from);
      return attachToNote(notes, request.params as RpcParams<"notes.attach">);
    }
    case "consent.answer":
      return answerConsent(
        s,
        { id: from, name: watches.deviceName?.(from) ?? shortId(from) },
        controls,
        request.params as RpcParams<"consent.answer">,
      );
    case "chat.read":
      return readChat(s, request.params as RpcParams<"chat.read">, from);
    case "chat.peek":
      return peekChat(s, request.params as RpcParams<"chat.peek">, from);
    case "terminal.read":
      return readTerminal(s, request.params as RpcParams<"terminal.read">, from);
    case "chat.send": {
      const sending = request.params as RpcParams<"chat.send">;
      return sendChat(s, sending, { device: from, attachments }, relay);
    }
    case "files.write.begin":
    case "files.mkdir":
      return serveFileDestination(s, request, watches, fileWrites, checkCurrent, by);
    case "files.write.chunk":
      await fileWrites.chunk(from, request.params as RpcParams<"files.write.chunk">);
      return {};
    case "files.write.end":
      return fileWrites.end(from, request.params as RpcParams<"files.write.end">);
    case "files.write.abort":
      await fileWrites.abort(from, request.params as RpcParams<"files.write.abort">);
      return {};
    case "files.list":
    case "files.read":
      return serveFileRead(s, request, watches, checkCurrent, by);
    case "files.resolve":
      return serveFileResolve(s, request, watches.files, watches.fileGrants);
    case "files.grant":
      return serveFileGrant(s, request, watches.files, watches.fileGrants);
    case "files.find":
    case "files.search":
      return serveFileSearch(s, request, watches, searching);
    case "system.stats": {
      if (!watches.files || !watches.stats) {
        throw new RpcFailure(RpcErrorCode.MethodNotFound, "system.stats is not served here");
      }
      const { workspaceId } = params as RpcParams<"system.stats">;
      if (!workspaceOf(s, workspaceId)) {
        throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
      }
      const stats = await watches.stats(workspaceId);
      if (!stats) throw new RpcFailure(RpcErrorCode.Unavailable, "the host cannot tell now");
      return stats;
    }
    case "git.status":
    case "git.diff":
    case "git.log":
    case "git.show": {
      const repositories = watches.repositories;
      if (!repositories) {
        throw new RpcFailure(RpcErrorCode.MethodNotFound, `${request.method} is not served yet`);
      }
      const { workspaceId } = request.params as { workspaceId: string };
      if (!workspaceOf(s, workspaceId)) {
        throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
      }
      if (request.method === "git.status") {
        return gitStatus(repositories, request.params as RpcParams<"git.status">);
      }
      if (request.method === "git.show") {
        return gitShow(repositories, request.params as RpcParams<"git.show">);
      }
      return request.method === "git.diff"
        ? gitDiff(repositories, request.params as RpcParams<"git.diff">)
        : gitLog(repositories, request.params as RpcParams<"git.log">);
    }
    case "chat.image":
      return chatImage(s, request.params as RpcParams<"chat.image">);
    case "chat.attach":
      return attachToChat(s, request.params as RpcParams<"chat.attach">, from, attachments);
    case "chat.upload.begin":
      return beginUpload(s, request.params as RpcParams<"chat.upload.begin">, from, uploads);
    case "chat.upload.chunk": {
      const { uploadId, offset, data } = request.params as RpcParams<"chat.upload.chunk">;
      uploads.chunk(from, uploadId, offset, data);
      return {};
    }
    case "chat.upload.end":
      return {
        attachmentId: uploads.end(from, (request.params as RpcParams<"chat.upload.end">).uploadId),
      };
    case "chat.answer":
      return answerChat(s, request.params as RpcParams<"chat.answer">);
    case "chat.interrupt":
      return interruptChat(s, request.params as RpcParams<"chat.interrupt">);
    case "chat.restart":
      return restartChat(s, request.params as RpcParams<"chat.restart">);
    case "chat.checkSignIn":
      return checkChatSignIn(s, request.params as RpcParams<"chat.checkSignIn">);
    case "chat.settings":
      return chatSettings(s, request.params as RpcParams<"chat.settings">);
    case "chat.configure":
      return configureChat(
        s,
        request.params as RpcParams<"chat.configure">,
        relay !== undefined,
        expectedMode,
      );
    case "chat.profile":
      return changeChatProfile(s, request.params as RpcParams<"chat.profile">);
    case "chat.commands":
      return chatCommands(s, request.params as RpcParams<"chat.commands">);
    case "chat.fileSuggestions":
      return chatFileSuggestions(s, request.params as RpcParams<"chat.fileSuggestions">);
    case "chat.command":
      return runChatCommand(s, request.params as RpcParams<"chat.command">, watches.folders, relay);
    case "chat.new":
      return newChat(s, request.params as RpcParams<"chat.new">, watches.files?.fs, relay);
    case "chat.wait":
      return waitOnChat(s, request.params as RpcParams<"chat.wait">);
    case "terminal.wait":
      return waitOnTerminalFor(s, request.params as RpcParams<"terminal.wait">);
    case "events.read":
      return readEvents(s, request.params as RpcParams<"events.read">);
    case "profiles.list":
      return listProfiles(s, request.params as RpcParams<"profiles.list">);
    case "profiles.usage": {
      const { from: _, ...usage } = params as RpcParams<"profiles.usage">;
      if (usage.workspaceId !== undefined && !workspaceOf(s, usage.workspaceId)) {
        throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
      }
      return s.ui("chat.usage", usage).catch(unavailable);
    }
    case "chat.rename":
      return renameChat(s, request.params as RpcParams<"chat.rename">);
    case "chat.tool":
      return chatTool(s, request.params as RpcParams<"chat.tool">);
    case "chat.original":
      return chatOriginal(s, request.params as RpcParams<"chat.original">);
    case "chat.panel":
      return chatPanel(s, request.params as RpcParams<"chat.panel">);
    case "chat.work":
      return chatWork(s, request.params as RpcParams<"chat.work">);
    case "chat.workItem":
      return chatWorkItem(s, request.params as RpcParams<"chat.workItem">);
    case "chat.stopTask":
      return stopChatTask(s, request.params as RpcParams<"chat.stopTask">);
    case "chat.runs":
      return chatRuns(s, request.params as RpcParams<"chat.runs">);
    case "chat.run":
      return chatRun(s, request.params as RpcParams<"chat.run">);
    case "chat.runRead":
      return readChatRun(s, request.params as RpcParams<"chat.runRead">, from);
    case "chat.stopRun":
      return stopChatRun(s, request.params as RpcParams<"chat.stopRun">);
    case "chat.rewindPreview":
      return previewChatRewind(s, request.params as RpcParams<"chat.rewindPreview">);
    case "chat.rewind":
      return rewindChat(s, request.params as RpcParams<"chat.rewind">);
    case "chat.fork":
      return forkChat(s, request.params as RpcParams<"chat.fork">, openedBy);
    case "chat.background":
      return backgroundChatTool(s, request.params as RpcParams<"chat.background">);
    case "chat.unqueue":
      return unqueueChat(s, request.params as RpcParams<"chat.unqueue">);
    case "chat.editHeld":
      return editHeldChat(s, request.params as RpcParams<"chat.editHeld">, from, relay);
    case "chat.withdraw":
      return withdrawChat(s, request.params as RpcParams<"chat.withdraw">);
    case "chat.hurry":
      return hurryChat(s, request.params as RpcParams<"chat.hurry">);
    case "folders.list":
      return listFolders(request.params as RpcParams<"folders.list">, watches.folders);
    case "workspace.create":
      return createWorkspace(
        s,
        request.params as RpcParams<"workspace.create">,
        watches.deviceName?.(from),
        watches.folders,
      );
    case "workspace.edit":
      return editWorkspace(s, request.params as RpcParams<"workspace.edit">);
    case "chat.remoteControl":
      return setChatRemoteControl(s, request.params as RpcParams<"chat.remoteControl">);
    case "chat.mcp":
      return workChatMcp(s, request.params as RpcParams<"chat.mcp">);
    case "chat.config":
      return workChatConfig(s, request.params as RpcParams<"chat.config">);
    case "history.list":
      return listHistory(s, request.params as RpcParams<"history.list">);
    case "chat.resume":
      return resumeChat(s, request.params as RpcParams<"chat.resume">, openedBy);
    case "chat.close":
      return closeChat(s, request.params as RpcParams<"chat.close">);
    case "terminal.input":
      return inputTerminal(s, request.params as RpcParams<"terminal.input">);
    case "terminal.shells":
      return terminalShells(s, request.params as RpcParams<"terminal.shells">);
    case "terminal.open":
      return openTerminal(
        s,
        request.params as RpcParams<"terminal.open">,
        watches.files?.fs,
        openedBy,
      );
    case "terminal.rename":
      return renameTerminal(s, request.params as RpcParams<"terminal.rename">);
    case "terminal.resize":
      return resizeTerminal(s, request.params as RpcParams<"terminal.resize">);
    case "terminal.close":
      return closeTerminal(s, request.params as RpcParams<"terminal.close">);
    case "terminal.answer":
      return answerTerminal(s, request.params as RpcParams<"terminal.answer">);
    default:
      throw new RpcFailure(RpcErrorCode.MethodNotFound, `${request.method} is not served yet`);
  }
}
