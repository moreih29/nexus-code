import { PROMPT_MAX_CHARS } from "../../../shared/claude/status";
import { createLogger } from "../../../shared/log/main";
import { cutText } from "../../../shared/util/cut-text";
import type { ActiveContextStore } from "./active-context";
import type { ChatAnswers } from "./chat-answers";
import type { PermissionAsks } from "./permission-asks";
import { MAIN_AGENT } from "./permission-dialogs";
import type { SessionActivityLog } from "./session-activity";
import type { ClaudeStatusBroker } from "./status";

export const log = createLogger("claude-hook");

export interface WorkspaceNameLookup {
  getName(id: string): string | null;
}

interface HookAgentHost {
  on(event: string, cb: (args: unknown) => void): () => void;
}

export interface HookChannelProvider {
  tryGetAgentChannel(
    workspaceId: string,
  ): Promise<import("../../infra/agent/channel").AgentChannel | null>;
}

export interface HookHandlerDeps {
  broker: ClaudeStatusBroker;
  activity?: SessionActivityLog;
  asks?: PermissionAsks;
  chatAnswers?: ChatAnswers;
  activeContext: ActiveContextStore;
  agentHost: HookAgentHost;
  channelProvider: HookChannelProvider;
  workspaceManager: WorkspaceNameLookup;
  getFocusedWindow: () => import("electron").BrowserWindow | null;
  electronNotificationCtor?: typeof import("electron").Notification;
  broadcastFn?: (channel: string, event: string, args: unknown) => void;
  connectWorkspace?: (workspaceId: string) => Promise<void>;
  focusMainWindow?: () => void;
  notificationsEnabled?: () => boolean;
}

export function extractNotificationMessage(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const p = payload as Record<string, unknown>;
  return typeof p.message === "string" ? p.message : undefined;
}

const PERMISSION_NOTIFICATION_TYPES = new Set(["permission_prompt", "worker_permission_prompt"]);

export function isPermissionNotification(payload: unknown): boolean {
  return PERMISSION_NOTIFICATION_TYPES.has(notificationType(payload) ?? "");
}

const INFORMATIONAL_NOTIFICATION_TYPES = new Set([
  "auth_success",
  "auth_storage_failure",
  "agent_completed",
  "push_notification",
  "computer_use_enter",
  "computer_use_exit",
  "quota_auto_resume_fired",
  "quota_auto_resume_stale",
  "quota_auto_resume_disabled",
  "model_refusal_fallback",
  "plugin_notification",
  "elicitation_complete",
  "elicitation_response",
]);

export function isInformationalNotification(payload: unknown): boolean {
  return INFORMATIONAL_NOTIFICATION_TYPES.has(notificationType(payload) ?? "");
}

export function isIdleNotification(payload: unknown): boolean {
  const type = notificationType(payload);
  if (type !== undefined) return type === "idle_prompt";
  return extractNotificationMessage(payload) === "Claude is waiting for your input";
}

function notificationType(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const type = (payload as Record<string, unknown>).notification_type;
  return typeof type === "string" ? type : undefined;
}

const SYSTEM_TURN = new RegExp(
  [
    "^<(?:task-notification|cross-session-message|teammate-message|agent-message|channel|tick",
    "|remote-review|slack-ping|slack-tag-message|coordinator-relay|system-reminder)[\\s>]",
    "|^(?:Another Claude session|A peer session) sent a message(?: while you were working)?:",
    "|^The [^\\n]+ plugin sent a message:\\n",
  ].join(""),
);

const PASTED = /<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g;

export function extractPrompt(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const prompt = (payload as Record<string, unknown>).prompt;
  if (typeof prompt !== "string") return undefined;
  const trimmed = prompt.trim();
  if (trimmed === "" || SYSTEM_TURN.test(trimmed)) return undefined;
  const own = trimmed.replace(PASTED, "$2").trim();
  if (own === "") return undefined;
  return own.length > PROMPT_MAX_CHARS ? `${cutText(own, PROMPT_MAX_CHARS)}…` : own;
}

export function extractFailure(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const p = payload as Record<string, unknown>;
  for (const field of [p.last_assistant_message, p.error]) {
    if (typeof field === "string" && field.trim() !== "") return field.trim();
  }
  return undefined;
}

export function sessionStartSource(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const source = (payload as Record<string, unknown>).source;
  return typeof source === "string" ? source : undefined;
}

export function toolCall(payload: unknown): string | undefined {
  const name = extractToolName(payload);
  if (name === undefined) return undefined;
  return `${name}\0${JSON.stringify((payload as Record<string, unknown>).tool_input ?? null)}`;
}

export function extractAgentId(payload: unknown): string {
  if (typeof payload !== "object" || payload === null) return MAIN_AGENT;
  const id = (payload as Record<string, unknown>).agent_id;
  return typeof id === "string" ? id : MAIN_AGENT;
}

export function extractToolName(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const p = payload as Record<string, unknown>;
  return typeof p.tool_name === "string" ? p.tool_name : undefined;
}

export function extractPromptId(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const id = (payload as Record<string, unknown>).prompt_id;
  return typeof id === "string" && id !== "" ? id : undefined;
}

export const PRINT_FRAMES = new Set([
  "print-start",
  "print-init",
  "print-tool-use",
  "print-tool-result",
  "print-text",
  "print-end",
]);

export const PRINT_WATCH = "print-watch";

export const PRINT_STOP_ANSWER = "stop";

export const TURN_HOOKS = new Set([
  "user-prompt-submit",
  "pre-tool-use",
  "notification",
  "permission-request",
  "stop",
  "stop-failure",
]);
