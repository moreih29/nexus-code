import {
  type AgentSender,
  RpcErrorCode,
  type RpcMethod,
  type RpcParams,
} from "../../../../packages/remote-protocol/src";
import {
  InstructionTextSchema,
  workspaceInstructionTarget,
} from "../../../shared/chat/instructions";
import type { RelaySender } from "../../../shared/chat/relay";
import { type CliUiOps, PROFILE_USAGE_REFRESH_TIMEOUT_MS } from "../../../shared/cli/ui";
import { shortId } from "../../../shared/util/short-id";
import type { CliServices } from "../cli/context";
import { openerOf } from "../cli/sender";
import { type AgentRequest, lifetimeOf, relaySenderOf } from "./agent-gate";
import { Attachments } from "./attachments";
import { isFileTransferMethod } from "./file-io";
import { FileWrites } from "./file-writes";
import { NoteIntake } from "./note-intake";
import { PhotoQuota } from "./notes";
import { OnceByKey } from "./once-by-key";
import { RpcFailure } from "./room";
import { route } from "./serve-routes";
import { ReadBudget } from "./serving/read-budget";
import type { RemoteServeOptions, RemoteServeRequest } from "./serving/types";
import { Uploads } from "./uploads";

export {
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
export {
  changeChatProfile,
  chatCommands,
  chatFileSuggestions,
  chatSettings,
  checkChatSignIn,
  configureChat,
  interruptChat,
  restartChat,
  runChatCommand,
  settingsOf,
} from "./serving/chat-config";
export {
  chatOriginal,
  chatPanel,
  chatRun,
  chatRuns,
  chatTool,
  DEFAULT_READ_ITEMS,
  fitOversizeCodexChildren,
  fitPage,
  listHistory,
  previewChatRewind,
  readChat,
  readChatRun,
  readEvents,
  runDetailOf,
  runRowOf,
} from "./serving/chat-details";
export {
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
export {
  fitsAsResult,
  SERVES,
  servesWith,
  tabOf,
  unavailable,
  workspaceOf,
} from "./serving/common";
export { listSessions, sessionAgents } from "./serving/sessions";
export { DEFAULT_TERMINAL_LINES, readTerminal } from "./serving/terminal";
export { createWorkspace } from "./serving/workspaces";

const AGENT_STAGED: ReadonlySet<string> = new Set(["chat.attach", "chat.upload.begin"]);

const KEYED: ReadonlySet<string> = new Set(["chat.new", "chat.fork", "terminal.open"]);

const AGENT_READS: ReadonlySet<string> = new Set([
  "sessions.list",
  "chat.read",
  "chat.peek",
  "chat.runRead",
  "chat.wait",
  "terminal.read",
  "terminal.wait",
  "events.read",
  "chat.commands",
  "chat.panel",
  "chat.tool",
  "chat.fileSuggestions",
  "chat.instructions",
  "settings.instructions",
  "chat.entryItem",
  "chat.rewindPreview",
  "chat.image",
  "history.list",
  "profiles.list",
  "profiles.usage",
  "terminal.shells",
  "notes.list",
  "notes.read",
  "notes.transcript",
  "notes.voiceNames.list",
  "notes.voiceSuggestions.list",
  "layout.get",
  "agentView.get",
  "browser.permissions",
]);

const READ_DEADLINES: Partial<Record<RpcMethod, number>> = {
  "chat.commands": 12_000,
  "chat.panel": 12_000,
  "chat.tool": 12_000,
  "chat.fileSuggestions": 12_000,
  "chat.instructions": 12_000,
  "settings.instructions": 12_000,
  "chat.entryItem": 12_000,
  "chat.rewindPreview": 12_000,
  "chat.image": 12_000,
  "history.list": 12_000,
  "profiles.list": 12_000,
  "profiles.usage": 12_000,
  "terminal.shells": 12_000,
  "notes.list": 12_000,
  "notes.read": 12_000,
  "notes.transcript": 12_000,
  "notes.voiceNames.list": 12_000,
  "notes.voiceSuggestions.list": 5 * 60_000,
  "layout.get": 12_000,
  "agentView.get": 12_000,
  "browser.permissions": 12_000,
};

export function serveWith(services: () => CliServices | null, watches: RemoteServeOptions = {}) {
  const { chats, sessions, terminals } = watches;
  const attachments = watches.attachments ?? new Attachments();
  const uploads = watches.uploads ?? new Uploads(attachments);
  const fileWrites = watches.fileWrites ?? new FileWrites();
  const photoQuota = watches.photoQuota ?? new PhotoQuota();
  const noteIntake = new NoteIntake();
  const once = new OnceByKey();
  const searching = new Map<string, number>();
  async function dispatch(services: CliServices, request: RemoteServeRequest) {
    const { from, method } = request;
    let { params } = request;
    let s = services;
    if (sessions && method === "sessions.watch") return sessions.watch(from, request.id);
    if (sessions && method === "sessions.unwatch") {
      return sessions.unwatch(from, params as RpcParams<"sessions.unwatch">);
    }
    if (chats && method === "chat.watch") {
      return chats.watch(from, params as RpcParams<"chat.watch">);
    }
    if (chats && method === "chat.unwatch") {
      return chats.unwatch(from, params as RpcParams<"chat.unwatch">);
    }
    if (terminals && method === "terminal.watch") {
      return terminals.watch(from, params as RpcParams<"terminal.watch">);
    }
    if (terminals && method === "terminal.older") {
      return terminals.older(from, params as RpcParams<"terminal.older">);
    }
    if (terminals && method === "terminal.unwatch") {
      return terminals.unwatch(from, params as RpcParams<"terminal.unwatch">);
    }
    const by = (params as { from?: AgentSender } | undefined)?.from;
    if (by && request.signal) s = askingWhileWanted(s, request.signal);
    if (
      (method === "sessions.reorder" ||
        method === "sessions.markSeen" ||
        method === "workspace.edit" ||
        method === "system.stats" ||
        method === "files.resolve" ||
        method === "files.grant") &&
      by !== undefined
    ) {
      throw new RpcFailure(RpcErrorCode.Forbidden, `${method} is not taken from agents`);
    }
    let relay: RelaySender | undefined;
    let expectedMode: string | undefined;
    if (by && !watches.agents) {
      throw new RpcFailure(RpcErrorCode.Forbidden, "agents' requests are not taken here");
    }
    const agentOnly =
      method === "settings.instructions" ||
      method === "settings.instructions.set" ||
      method === "notes.voiceNames.delete";
    if (agentOnly && !by)
      throw new RpcFailure(RpcErrorCode.Forbidden, "an agent sender is required");
    if (method === "settings.instructions.set") {
      const edit = params as RpcParams<"settings.instructions.set">;
      if (!InstructionTextSchema.safeParse(edit.text).success)
        throw new RpcFailure(RpcErrorCode.InvalidParams, "invalid persistent instruction text");
      if (edit.layer === "workspace") {
        watches.agents?.checkRead();
        const workspaces = s.listWorkspaces();
        const workspace = workspaces.find(({ id }) => id === edit.workspaceId);
        if (!workspace) throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
        const target = workspaceInstructionTarget(workspace, workspaces);
        if (!target) throw new RpcFailure(RpcErrorCode.NotFound, "no parent workspace");
        params = { ...edit, workspaceId: target.id };
      }
    }
    const checkInHandler = isFileTransferMethod(method);
    const readOnly = AGENT_READS.has(method) || AGENT_STAGED.has(method);
    if (by && (readOnly || checkInHandler)) watches.agents?.checkRead();
    if (by && watches.agents && !readOnly && !checkInHandler) {
      const device = { id: from, name: watches.deviceName?.(from) ?? shortId(from) };
      relay = relaySenderOf(by, device);
      const ids = method === "chat.send" ? (params as { attachments?: string[] }).attachments : [];
      expectedMode = await watches.agents.check(s, {
        device,
        method,
        params: params as AgentRequest["params"],
        ...(ids?.length ? { attached: attachments.describe(from, ids) } : {}),
        ...lifetimeOf(request),
      });
    }
    const checkCurrent = () => {
      if (request.isCurrent?.() === false) {
        throw new RpcFailure(RpcErrorCode.Unavailable, "the requesting device left the room");
      }
      request.signal?.throwIfAborted();
    };
    if (by && !readOnly && !checkInHandler) {
      checkCurrent();
      const asking = s;
      s = {
        ...asking,
        ui: (op, args, timeoutMs) => {
          checkCurrent();
          return asking.ui(op, args, timeoutMs);
        },
        answerClaudeAsk: (...args) => {
          checkCurrent();
          return asking.answerClaudeAsk(...args);
        },
      };
    }
    const controls = watches.controls?.() ?? { chat: false, terminal: false };
    const openedBy = openerOf(relay);
    return route({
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
    });
  }

  return async (request: RemoteServeRequest) => {
    const s = services();
    if (!s) throw new RpcFailure(RpcErrorCode.Unavailable, "the app is still starting");
    const timeout =
      request.method === "profiles.usage" && (request.params as RpcParams<"profiles.usage">).refresh
        ? PROFILE_USAGE_REFRESH_TIMEOUT_MS
        : READ_DEADLINES[request.method];
    if (KEYED.has(request.method)) {
      const { key } = request.params as { key?: string };
      if (key) return once.run([request.from, request.method, key], () => dispatch(s, request));
    }
    if (timeout === undefined) return dispatch(s, request);
    const budget = new ReadBudget(s, request.method, request.from, timeout);
    const reader: CliServices = {
      ...s,
      ui: (op, args, ms) => budget.ui(op, args, ms ?? (op === "tabs.list" ? 2_000 : timeout)),
    };
    return budget.run(() => dispatch(reader, request));
  };
}

export { DEFAULT_EVENTS } from "./serving/chat-details";
export { MAX_SEARCHES_PER_DEVICE } from "./serving/files";
export type { WorkspaceGit } from "./serving/sessions";

function askingWhileWanted(services: CliServices, signal: AbortSignal): CliServices {
  return {
    ...services,
    ui: (op, args, timeoutMs) =>
      op === "consent.ask"
        ? (services.consents.ask(
            args as CliUiOps["consent.ask"]["args"],
            timeoutMs,
            signal,
          ) as Promise<CliUiOps[typeof op]["result"]>)
        : services.ui(op, args, timeoutMs),
  };
}
