import type { ProfileConnection } from "../../../../shared/agent-profiles/connection";
import { profileOf } from "../../../../shared/agent-profiles/profiles";
import type { RelayedMessage, RelaySender } from "../../../../shared/chat/relay";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import type { ChatChosen, ProfileMove } from "../../../../shared/types/layout";
import { useAgentProfilesStore } from "../../../state/stores/agent-profiles";
import type { ChatModel } from "../model";
import type { ChatTabState } from "../store";
import type { QueuedMessage } from "../transport/queue";

export interface AgentTarget {
  workspaceId: string;
  tabId: string;
  cwd: string;
  profileId?: string;
  moves?: readonly ProfileMove[];
  chosen?: ChatChosen;
}

export interface AgentHooks<Model extends ChatModel = ChatModel> {
  instructions?: (conversationId?: string) => string;
  onCopied?: (from: string, to: string, at: number) => void;
  onFirstMessage?: (text: string) => void;
  onTitle?: (title: string) => void;
  onProfile?: (profileId: string) => void;
  onMoves?: (moves: readonly ProfileMove[]) => void;
  onRelayed?: (record: RelayedMessage) => void;
  onChosen?: (chosen: ChatChosen) => void;
  onTurnEnd?: (model: Model) => void;
}

export interface RewindPreview {
  canRewind: boolean;
  error?: string;
  filesChanged: string[];
  insertions: number;
  deletions: number;
}

export type PermissionAnswer =
  | {
      kind: "allow";
      updatedInput?: Record<string, unknown>;
      updatedPermissions?: unknown[];
    }
  | {
      kind: "allow-always";
      suggestions?: unknown[];
    }
  | { kind: "deny"; message?: string }
  | { kind: "deny-stop"; message?: string };

export type Reply = Record<string, unknown>;

export interface PendingReply {
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface SendOptions {
  from?: RelaySender;
  id?: string;
  device?: string;
  now?: boolean;
  queued?: QueuedMessage;
  localSubmission?: boolean;
}

export interface HeldMessage {
  heldId: string;
  afterTurn?: true;
}

export function choiceOf(
  model: string | undefined,
  effort: string | undefined,
): ChatChosen | undefined {
  return model || effort
    ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
    : undefined;
}

let counter = 0;

export function nextId(): string {
  counter += 1;
  return `app-${Date.now().toString(36)}-${counter}`;
}

export function savedConnection(
  agent: ChatAgent,
  profileId: string | undefined,
): ProfileConnection | undefined {
  return profileOf(useAgentProfilesStore.getState().config, agent, profileId).connection;
}

export function phaseAfter(phase: ChatTabState["phase"], model: ChatModel): ChatTabState["phase"] {
  if (model.process === "exited" && (phase === "ready" || phase === "held")) return "ended";
  if (model.process === "running" && (phase === "ended" || phase === "held")) return "ready";
  return phase;
}
