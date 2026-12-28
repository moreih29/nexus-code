import type { z } from "zod";

import { ChatUpdateSchema, SessionsUpdateSchema, TerminalUpdateSchema } from "./rpc-content.js";
import { chatMethods } from "./rpc-methods-chat.js";
import { fileMethods } from "./rpc-methods-files.js";
import { sessionMethods } from "./rpc-methods-sessions.js";
import { toolMethods } from "./rpc-methods-tools.js";

export type {
  AgentItemsChange,
  ChatAppend,
  ChatCommand,
  ChatConfig,
  ChatPage,
  ChatPeek,
  ChatPeekTurn,
  ChatSettings,
  ChatStreamAppend,
  ChatUpdate,
  DiffHunk,
  FileAccessErrorData,
  FileGrantPurpose,
  FileLinkSource,
  FileResolved,
  NoteCounts,
  NoteRecordingInfo,
  PastSession,
  ProfileConnectionView,
  SessionsUpdate,
  TerminalCaret,
  TerminalUpdate,
} from "./rpc-content.js";
export {
  AgentItemsChangeSchema,
  ChatAppendSchema,
  ChatCommandSchema,
  ChatConfigSchema,
  ChatPageSchema,
  ChatPeekSchema,
  ChatPeekTurnSchema,
  ChatSettingsSchema,
  ChatStreamAppendSchema,
  ChatUpdateSchema,
  ChatUpdateStatusSchema,
  CommitHashSchema,
  DEFAULT_PEEK_TURNS,
  DiffHunkSchema,
  FILE_GRANT_IDLE_MS,
  FILE_GRANT_MAX_MS,
  FileAccessErrorDataSchema,
  FileGrantPurposeSchema,
  FileGrantTokenSchema,
  FileLinkSourceSchema,
  FileResolvedSchema,
  GitFileSchema,
  MAX_BYTES_CHUNK,
  MAX_FILE_RESOLVE_LINKS,
  MAX_FILE_SOURCE_PARENT_BYTES,
  MAX_FILE_SUGGESTIONS,
  MAX_FILE_WRITE_BYTES,
  MAX_FIND_RESULTS,
  MAX_LIST_ENTRIES,
  MAX_MARK_SEEN,
  MAX_PEEK_BYTES,
  MAX_PEEK_RECEIVED_TEXT,
  MAX_PEEK_REPLY,
  MAX_PEEK_SENDER,
  MAX_PEEK_STREAMING,
  MAX_PEEK_TOOL_NAME,
  MAX_PEEK_TOOLS,
  MAX_PEEK_TURNS,
  MAX_PEEK_USER_TEXT,
  MAX_READ_BYTES,
  MAX_READ_ITEMS,
  MAX_SEARCH_MATCHES,
  NoteCountsSchema,
  NoteRecordingInfoSchema,
  PastSessionSchema,
  ProfileConnectionViewSchema,
  SessionsUpdateSchema,
  TerminalCaretSchema,
  TerminalUpdateSchema,
} from "./rpc-content.js";
export type {
  RpcError,
  RpcMessage,
  RpcNotification,
  RpcRequest,
  RpcResponse,
} from "./rpc-envelope.js";
export {
  RpcErrorCode,
  RpcErrorSchema,
  RpcIdSchema,
  RpcMessageSchema,
  RpcNotificationSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  readableList,
} from "./rpc-envelope.js";
export type {
  AgentSender,
  ChatRun,
  ConsentAnswer,
  RemoteConsent,
  RemoteConsentResolution,
  RemoteRecording,
  RemoteSession,
  RemoteSessionAgent,
  RemoteSessionGoal,
  RemoteWorkspace,
  RequestCancel,
  SessionEvent,
  SessionState,
  TerminalKey,
} from "./rpc-sessions.js";
export {
  AGENT_CONSENT_MS,
  AgentSenderSchema,
  ChatRunSchema,
  ChatWaitStateSchema,
  ConsentAnswerSchema,
  FILE_GRANTS_SCHEMA,
  ImageMediaTypeSchema,
  MAX_AGENT_DESCRIPTION,
  MAX_AGENT_REQUESTS_PER_MINUTE,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_CHAT_RUNS,
  MAX_CONSENT_RESOLUTIONS,
  MAX_DEVICE_AGENT_REQUESTS_PER_MINUTE,
  MAX_DICTATION_HEARD,
  MAX_FOLDERS,
  MAX_IMAGE_EDGE,
  MAX_LISTED_NOTES,
  MAX_NOTE_MARKDOWN_PAGE,
  MAX_RECORDING_AUDIO_BYTES,
  MAX_RECORDING_LINE_TEXT,
  MAX_RECORDING_LINES,
  MAX_RECORDING_PART_LINES,
  MAX_RECORDING_TAKES,
  MAX_RUN_TEXT,
  MAX_SESSION_AGENTS,
  MAX_SESSION_GOAL,
  MAX_SESSION_OPENER_NAME,
  MAX_TRANSCRIPT_LINES,
  MAX_UPLOAD_BYTES,
  MAX_WAIT_MS,
  NOTE_PAGES_SCHEMA,
  REQUEST_CANCEL,
  RecordingAudioMediaTypeSchema,
  RecordingIdSchema,
  type RecordingLine,
  RecordingLineSchema,
  RemoteConsentResolutionSchema,
  RemoteConsentSchema,
  RemoteRecordingSchema,
  RemoteSessionAgentSchema,
  RemoteSessionGoalSchema,
  RemoteSessionSchema,
  RemoteWorkspaceSchema,
  RequestCancelSchema,
  RUN_ITEMS_SCHEMA,
  SessionEventSchema,
  SessionStateSchema,
  TERMINAL_KEYS,
  TerminalKeySchema,
  UNSTARTED_TERMINALS_SCHEMA,
  UNTIMED_CONSENT_SCHEMA,
} from "./rpc-sessions.js";

export const RPC_METHODS = {
  ...sessionMethods,
  ...chatMethods,
  ...fileMethods,
  ...toolMethods,
} as const;

export type RpcMethod = keyof typeof RPC_METHODS;
export type RpcParams<M extends RpcMethod> = z.infer<(typeof RPC_METHODS)[M]["params"]>;
export type RpcResult<M extends RpcMethod> = z.infer<(typeof RPC_METHODS)[M]["result"]>;

export const RPC_NOTIFICATIONS = {
  "sessions.update": SessionsUpdateSchema,
  "chat.update": ChatUpdateSchema,
  "terminal.update": TerminalUpdateSchema,
} as const;

export type RpcNotificationMethod = keyof typeof RPC_NOTIFICATIONS;
export type RpcNotificationParams<M extends RpcNotificationMethod> = z.infer<
  (typeof RPC_NOTIFICATIONS)[M]
>;

export function isRpcMethod(method: string): method is RpcMethod {
  return Object.hasOwn(RPC_METHODS, method);
}
