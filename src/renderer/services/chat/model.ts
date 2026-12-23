import type { ClaudeTurnResult } from "../../../shared/claude/turn-result";
import type { RetryReason, TurnFailure } from "./api-errors";
import type { ClaudeGoal } from "./goal";

export type LineDir = "out" | "in" | "sys";

export interface ChatLine {
  seq: number;
  dir: LineDir;
  message?: unknown;
  text?: string;
  at?: number;
  replay?: boolean;
}

export interface ImageBlock {
  mediaType: string;
  data: string;
  remote?: RemoteImageRef;
  reduced?: boolean;
}

export type RemoteImageRef =
  | { kind: "user"; itemKey: string; index: number }
  | { kind: "tool"; toolUseId: string; index: number }
  | { kind: "held"; id: string; index: number };

export function remoteImageKey(ref: RemoteImageRef): string {
  const id = ref.kind === "user" ? ref.itemKey : ref.kind === "tool" ? ref.toolUseId : ref.id;
  return JSON.stringify([ref.kind, id, ref.index]);
}

export interface ChatMediaAccess {
  scope: string;
  signal: AbortSignal | null;
}

export type PictureSize = "screen" | "thumbnail";

export interface ImageLoader {
  (image: ImageBlock, size?: PictureSize): Promise<ImageBlock>;
  access: ChatMediaAccess | null;
  known(ref: RemoteImageRef, size?: PictureSize): ImageBlock | undefined;
  subscribe(
    ref: RemoteImageRef,
    listener: (image: ImageBlock | null) => void,
    size?: PictureSize,
  ): () => void;
}

export interface UserItem {
  kind: "user";
  key: string;
  mergedInto?: string;
  uuid?: string;
  text: string;
  images: ImageBlock[];
  state: "sent" | "taken";
  sentUuid?: string;
  clientNonce?: string;
  clientDeviceId?: string;
  peerWritePending?: boolean;
  optimistic?: {
    status: "sending" | "accepted" | "failed" | "unconfirmed";
    queued: boolean;
    fileNames: string[];
    submittedAt: number;
    error?: string;
  };
  queued?: boolean;
  turnId?: string;
  turnResult?: { error?: string };
  forkable?: boolean;
  rewindable?: boolean;
  at?: number;
}

export function isWaiting(item: ChatItem): item is UserItem {
  return item.kind === "user" && item.state === "sent" && item.queued === true;
}

export type AssistantBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool"; toolUseId: string };

export interface AssistantItem {
  kind: "assistant";
  key: string;
  messageId: string;
  turnId?: string;
  uuid?: string;
  blocks: AssistantBlock[];
  forkable?: boolean;
  at?: number;
}

export type NoticeCode =
  | "interrupted"
  | "exited"
  | "restarted"
  | "connection_restarted"
  | "compacted"
  | "cleared"
  | "error"
  | "dropped"
  | "not_resumed"
  | "review"
  | "goal_set"
  | "goal_cleared"
  | "goal_met"
  | "goal_failed";

export interface NoticeItem {
  kind: "notice";
  key: string;
  code: NoticeCode;
  detail?: string;
  at?: number;
}

export interface MessageSource {
  kind: string;
  name?: string;
  agent?: string;
  workspaceId?: string;
  tabId?: string;
  device?: { id: string; name: string };
}

export interface ReceivedItem {
  kind: "received";
  key: string;
  uuid?: string;
  from: MessageSource;
  text: string;
  images?: ImageBlock[];
  at?: number;
}

export interface TaskEndItem {
  kind: "task_end";
  key: string;
  taskId: string;
  status: string;
  description?: string;
  taskType?: string;
  summary?: string;
  toolUseId?: string;
  wakes?: boolean;
  at?: number;
}

export interface ShellItem {
  kind: "shell";
  key: string;
  command: string;
  stdout?: string;
  stderr?: string;
  at?: number;
}

export type ChatItem =
  | UserItem
  | AssistantItem
  | NoticeItem
  | ReceivedItem
  | TaskEndItem
  | ShellItem;

export const TYPED_COMMAND_KEY = "typed-";

export function isSaid(item: ChatItem): item is UserItem | ReceivedItem {
  if (item.kind === "received") return true;
  return item.kind === "user" && !item.key.startsWith(TYPED_COMMAND_KEY);
}

export function opensTurn(item: ChatItem): boolean {
  return (
    item.kind === "user" ||
    item.kind === "received" ||
    (item.kind === "task_end" && item.wakes === true)
  );
}

export interface ToolResult {
  text: string;
  truncated?: boolean;
  isError: boolean;
  structured?: unknown;
  images: ImageBlock[];
}

export interface ToolCall {
  id: string;
  name: string;
  displayName?: string;
  input: unknown;
  partialInput?: string;
  status: "streaming" | "running" | "done" | "error" | "denied" | "stopped";
  result?: ToolResult;
  parentToolUseId: string | null;
}

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  displayName?: string;
  input: Record<string, unknown>;
  description?: string;
  suggestions: unknown[];
  decisionReason?: string;
  toolUseId?: string;
  agentId?: string;
  preview?: ToolCall;
}

export interface StreamingBlock {
  type: "text" | "thinking" | "tool_use";
  text: string;
  toolUseId?: string;
}

export interface StreamingMessage {
  messageId: string;
  blocks: Record<number, StreamingBlock>;
}

export interface TurnState {
  id?: string;
  startedAt?: number;
  lastActivityAt?: number;
  outputTokens: number;
  thinkingTokens: number;
  status?: string;
  retry?: TurnRetry;
}

export interface TurnRetry {
  attempt: number;
  maxRetries?: number;
  delayMs?: number;
  at?: number;
  status?: number;
  reason?: RetryReason;
}

export function noteTurnActivity(model: ChatModel, at: number | undefined): void {
  const turn = model.turn;
  if (turn && at !== undefined && at > (turn.lastActivityAt ?? -Infinity)) {
    model.turn = { ...turn, lastActivityAt: at };
  }
}

export interface ModelInfo {
  value: string;
  resolvedModel?: string;
  displayName?: string;
  description?: string;
  supportedEffortLevels?: string[];
  isDefault?: boolean;
  serviceTiers?: string[];
  fastTier?: { id: string; description?: string; isDefault: boolean };
}

export function modelRunning<M extends Pick<ModelInfo, "value" | "resolvedModel">>(
  models: readonly M[],
  id: string,
): M | undefined {
  const wanted = id.toLowerCase();
  const running = models.filter((m) => m.resolvedModel?.toLowerCase() === wanted);
  return running.find((m) => m.value !== "default") ?? running[0];
}

export function currentModelInfo(
  models: readonly ModelInfo[],
  current: string | undefined,
  chosen?: string,
): ModelInfo | undefined {
  if (!current) return models.find((m) => m.value === "default");
  const named =
    chosen && longContextBase(chosen) !== "default"
      ? models.filter((m) => m.value !== "default")
      : models;
  return modelInfoOf(named, current) ?? modelInfoOf(models, current);
}

function longContextBase(model: string): string {
  return model.replace(/\[[^\]]*\]$/, "");
}

function modelInfoOf(models: readonly ModelInfo[], current: string): ModelInfo | undefined {
  const base = longContextBase(current);
  return (
    models.find((m) => m.value === current) ??
    models.find((m) => m.resolvedModel === current) ??
    models.find((m) => m.value === base || m.resolvedModel === base) ??
    models
      .filter((m) => current.startsWith(m.value))
      .sort((a, b) => b.value.length - a.value.length)[0]
  );
}

export interface CommandInfo {
  name: string;
  description?: string;
  argumentHint?: string;
  aliases?: string[];
  builtin?: boolean;
}

export interface InitializeInfo {
  commands: CommandInfo[];
  models: ModelInfo[];
  remoteControl: boolean;
  outputStyles?: string[];
  account?: AccountInfo;
}

export interface AccountInfo {
  email?: string;
  organization?: string;
  subscription?: string;
  provider?: string;
}

export interface ResultInfo {
  subtype: string;
  turnId?: string;
  durationMs?: number;
  numTurns?: number;
  costUsd?: number;
  terminalReason?: string;
  outcome: ClaudeTurnResult["outcome"];
  error?: string;
  failure?: TurnFailure;
  at?: number;
}

export interface TaskInfo {
  taskId: string;
  type: string;
  description: string;
  status: string;
  toolUseId?: string;
  subagentType?: string;
  prompt?: string;
  backgrounded?: boolean;
  startedAt?: number;
  endedAt?: number;
  summary?: string;
  outputFile?: string;
  totalTokens?: number;
  toolUses?: number;
  durationMs?: number;
  lastToolName?: string;
  activity?: string;
}

export interface McpServerInfo {
  name: string;
  status: string;
  scope?: string;
  transport?: string;
}

export interface RateLimitInfo {
  status: string;
  resetsAt?: number;
  rateLimitType?: string;
}

export interface ChatModel {
  lastSeq: number;
  items: ChatItem[];
  tools: Record<string, ToolCall>;
  permissions: PermissionRequest[];
  streaming: StreamingMessage | null;
  sessionId?: string;
  model?: string;
  chosenModel?: string;
  permissionMode?: string;
  confirmedPermissionMode?: string;
  effort?: string;
  cwd?: string;
  version?: string;
  init?: InitializeInfo;
  slashCommands?: CommandInfo[];
  running: boolean;
  turn: TurnState | null;
  process: "none" | "running" | "exited";
  exit?: { code: number | null; signal?: string; stderrTail?: string };
  lastResult?: ResultInfo;
  costUsd?: number;
  processCostUsd?: number;
  clears?: number;
  bypassBlocked?: string;
  rateLimit?: RateLimitInfo;
  contextUsage?: unknown;
  usage?: unknown;
  mcp?: McpServerInfo[];
  remoteControl?: { enabled: boolean; sessionUrl?: string };
  tasks: Record<string, TaskInfo>;
  agentItems: Record<string, AssistantItem[]>;
  interrupting?: boolean;
  interruptRequestId?: string;
  outgoing: Record<string, { subtype: string; request: Record<string, unknown> }>;
  resumed?: boolean;
  goal?: ClaudeGoal | null;
}

export function emptyModel(): ChatModel {
  return {
    lastSeq: 0,
    items: [],
    tools: {},
    permissions: [],
    streaming: null,
    running: false,
    turn: null,
    process: "none",
    outgoing: {},
    tasks: {},
    agentItems: {},
  };
}
