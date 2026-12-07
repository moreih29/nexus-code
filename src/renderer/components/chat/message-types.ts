import type { ProfileMove } from "../../../shared/types/layout";
import type { AssistantItem, TaskEndItem, UserItem } from "../../services/chat/model";
import type { ToolRowStatuses } from "../../services/chat/running";

export const NO_TOOL_STATUSES: ToolRowStatuses = {};

export interface OlderMessages {
  count?: number;
  hasEarlier?: boolean;
  loading: boolean;
  load(): void;
}

export type ShownMove = ProfileMove & { label?: string };

export interface CallReveal {
  toolUseId: string;
  seq: number;
}

export interface MessageActions {
  running: boolean;
  canFork: boolean;
  onFork?: (item: UserItem | AssistantItem) => void;
  canForkItem?: (item: UserItem | AssistantItem) => boolean;
  canRewindItem?: (item: UserItem) => boolean;
  onRewind?: (item: UserItem) => void;
  onRecoverSubmission?: (itemKey: string) => void;
  onBackground?: (toolUseId: string) => void;
  waiting?: ReadonlySet<string>;
  taskShower?: (item: TaskEndItem) => (() => void) | undefined;
}

export function backgroundOf(actions: MessageActions | undefined, toolUseId: string) {
  return actions?.waiting?.has(toolUseId) ? undefined : actions?.onBackground;
}

export interface ItemContext {
  workspaceId: string;
  tabId: string | undefined;
  cwd: string;
  rootPath: string;
  actions?: MessageActions;
  wholeConversation: boolean;
}
