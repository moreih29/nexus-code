import { type ChatPeek, fitPeek } from "../../../../packages/remote-protocol/src";
import { profileOf, profilesOf } from "../../../shared/agent-profiles/profiles";
import type { CliChatInfo, CliLimitResume } from "../../../shared/cli/ui";
import { sameFolder } from "../../../shared/fs/drive-path";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import type { LimitResume } from "../../../shared/types/layout";
import { ipcCallResult, unwrapIpcResult } from "../../ipc/client";
import { useAgentProfilesStore } from "../../state/stores/agent-profiles";
import { type Tab, useTabsStore } from "../../state/stores/tabs";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import { type AgentTabController, agentTabController } from "../chat/agent-tab";
import { FAILURE } from "../chat/failure-text";
import type { ChatItem, UserItem } from "../chat/model";
import { relayedOf } from "../chat/relayed";
import { chatKey, useChatStore } from "../chat/store";
import { sendUnseen } from "../chat/transport/submission";
import { type ChatSource, conversationOf } from "../remote/chat-page";
import {
  ClaudeTail,
  peekOfChat,
  peekOfRollout,
  peekTurnCount,
  peekUnavailable,
} from "../remote/chat-peek";
import { tabSource } from "../remote/chat-watch";
import { cliProfileName } from "../remote/profile-name";
import { runSourceOf } from "../remote/run-page";
import { type ChatTabExtras, chatInfoOf } from "./chat-view";
import { UiRequestError } from "./handler";

export function opened(workspaceId: string, tabId: string): boolean {
  return useChatStore.getState().tabs[chatKey(workspaceId, tabId)] !== undefined;
}

export async function openedTab(
  workspaceId: string,
  tabId: string,
  fullTranscript = false,
): Promise<AgentTabController> {
  const target = agentTabController(workspaceId, tabId);
  if (!target) throw new UiRequestError("that tab is not a Claude or Codex tab");
  const cold = !opened(workspaceId, tabId);
  if (target.agent === "claude" && fullTranscript) await target.controller.openToRead(cold);
  else if (cold) await target.controller.open();
  return target;
}

export async function readableTab(workspaceId: string, tabId: string): Promise<AgentTabController> {
  const target = agentTabController(workspaceId, tabId);
  if (!target) throw new UiRequestError("that tab is not a Claude or Codex tab");
  if (target.agent === "claude") await target.controller.openToRead();
  else if (!opened(workspaceId, tabId)) await target.controller.open();
  return target;
}

export function readSubagents(
  target: AgentTabController,
  toolUseIds: readonly string[],
): Promise<void> {
  if (target.agent !== "claude" || toolUseIds.length === 0) return Promise.resolve();
  return Promise.all(toolUseIds.map((id) => target.controller.loadSubagent(id))).then(
    () => {},
    () => {},
  );
}

export function workspaceRoot(workspaceId: string): string {
  const root = useWorkspacesStore.getState().workspaces.find((w) => w.id === workspaceId)?.rootPath;
  if (!root) throw new UiRequestError("no such workspace");
  return root;
}

export function chatPropsOf(workspaceId: string, tabId: string) {
  const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
  return tab?.type === "claude" || tab?.type === "codex" ? tab.props : null;
}

function profileShown(workspaceId: string, tabId: string, agent: ChatAgent): string | undefined {
  const config = useAgentProfilesStore.getState().config;
  if (profilesOf(config, agent).length < 2) return undefined;
  const props = chatPropsOf(workspaceId, tabId);
  return cliProfileName(profileOf(config, agent, props?.profileId));
}

export function infoOf(
  workspaceId: string,
  tabId: string,
  { agent }: AgentTabController,
  includeWaitingId?: boolean,
) {
  const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
  const info = chatInfoOf(agent, chat, sendUnseen(workspaceId, tabId));
  const waitingId = includeWaitingId && info.waiting && chat?.model.permissions[0]?.requestId;
  return { ...withProfile(workspaceId, tabId, info), ...(waitingId ? { waitingId } : {}) };
}

function openingToShow(workspaceId: string, tabId: string, target: AgentTabController): boolean {
  const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
  return (
    target.controller.isOpening && chat?.phase === "starting" && !sendUnseen(workspaceId, tabId)
  );
}

export function peekChatInfo(
  workspaceId: string,
  tabId: string,
  includeWaitingId?: boolean,
): CliChatInfo & { waitingId?: string } {
  const target = agentTabController(workspaceId, tabId);
  if (!target) throw new UiRequestError("that tab is not a Claude or Codex tab");
  if (!opened(workspaceId, tabId) || openingToShow(workspaceId, tabId, target)) {
    return withProfile(workspaceId, tabId, chatInfoOf(target.agent, undefined, false));
  }
  return infoOf(workspaceId, tabId, target, includeWaitingId);
}

async function storedPeek(
  workspaceId: string,
  tab: Extract<Tab, { type: "claude" | "codex" }>,
  turns: number | undefined,
): Promise<ChatPeek> {
  const { props } = tab;
  const sessionId = tab.type === "claude" ? tab.props.sessionId : tab.props.threadId;
  if (!sessionId) return peekUnavailable("missing");
  const read = async (cursor?: string) =>
    unwrapIpcResult(
      await ipcCallResult("chat", "peekTail", {
        workspaceId,
        agent: tab.type,
        sessionId,
        ...(props.profileId ? { profileId: props.profileId } : {}),
        turns: peekTurnCount(turns),
        ...(cursor ? { cursor } : {}),
      }),
    );
  const tail = await read();
  if (tail.offline) return peekUnavailable("offline");
  const relayed = relayedOf(props);
  if (tail.codex) return peekOfRollout(tail.codex, relayed, turns);
  if (!tail.claude) return peekUnavailable("missing");
  const claude = new ClaudeTail(tail.claude);
  try {
    for (let cursor = claude.cursor; cursor; cursor = claude.cursor) {
      const page = (await read(cursor)).claude;
      if (!page) break;
      claude.prepend(page);
    }
  } catch {}
  return claude.peek(relayed, turns);
}

export async function peekChat(
  workspaceId: string,
  tabId: string,
  turns?: number,
): Promise<ChatPeek> {
  const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
  if (tab?.type !== "claude" && tab?.type !== "codex") {
    throw new UiRequestError("that tab is not a Claude or Codex tab");
  }
  const source = tabSource(workspaceId, tabId, tab.type);
  const open = source ? peekOfChat(source, turns) : undefined;
  if (open && (open.turns.length > 0 || open.status.running)) return open;
  const stored = await storedPeek(workspaceId, tab, turns);
  if (!open) return stored;
  if (stored.turns.length === 0) {
    return stored.unavailable ? { ...open, unavailable: stored.unavailable } : open;
  }
  return fitPeek({ ...open, turns: stored.turns, ...(stored.more ? { more: true } : {}) });
}

export function askMcp(workspaceId: string, tabId: string, target: AgentTabController): void {
  const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
  if (target.agent === "claude" && chat && !chat.model.mcp) {
    target.controller.refreshPanel(["mcp"]);
  }
}

export function withProfile(workspaceId: string, tabId: string, info: CliChatInfo): CliChatInfo {
  const profile = profileShown(workspaceId, tabId, info.agent);
  const props = chatPropsOf(workspaceId, tabId);
  const cwd = props?.cwd;
  const root = useWorkspacesStore.getState().workspaces.find((w) => w.id === workspaceId)?.rootPath;
  const own = cwd && root && !sameFolder(cwd, root);
  const limitResume = info.state === "working" ? undefined : cliLimitResume(props?.limitResume);
  return {
    ...info,
    ...(profile ? { profile } : {}),
    ...(own ? { cwd } : {}),
    ...(limitResume ? { limitResume } : {}),
  };
}

function cliLimitResume(record: LimitResume | undefined): CliLimitResume | undefined {
  if (!record || record.state === "sent") return undefined;
  return {
    state: record.state,
    ...(record.at !== undefined ? { at: record.at } : {}),
    ...(record.resetsAt !== undefined ? { resetsAt: record.resetsAt } : {}),
    ...(record.tries > 0 ? { tries: record.tries } : {}),
  };
}

export function extrasOf(workspaceId: string, tabId: string, agent: ChatAgent): ChatTabExtras {
  const props = chatPropsOf(workspaceId, tabId);
  if (!props) return {};
  const config = useAgentProfilesStore.getState().config;
  const moves = props.moves?.map((move) => ({
    after: move.after,
    profile: cliProfileName(profileOf(config, agent, move.profileId)),
  }));
  const relayed = relayedOf(props);
  return {
    ...(relayed ? { relayed } : {}),
    ...(moves ? { moves } : {}),
  };
}

export async function claudeTab(workspaceId: string, tabId: string, opened = false) {
  const target = await (opened ? openedTab(workspaceId, tabId) : readableTab(workspaceId, tabId));
  if (target.agent !== "claude") throw new UiRequestError("only a Claude chat can do that");
  return target.controller;
}

export function itemByKey(
  workspaceId: string,
  tabId: string,
  itemKey: string,
  agent: ChatAgent = "claude",
): ChatItem {
  const item = conversationOf(sourceOf(workspaceId, tabId, agent)).items.find(
    (each) => each.key === itemKey,
  );
  if (!item) throw new UiRequestError(`no item ${itemKey} in that tab`);
  return item;
}

export function userMessageByKey(
  workspaceId: string,
  tabId: string,
  itemKey: string,
): UserItem & { uuid: string } {
  const item = itemByKey(workspaceId, tabId, itemKey);
  if (item.kind !== "user") throw new UiRequestError(`no message ${itemKey} of the user's there`);
  if (!item.uuid) throw new UiRequestError("that message has no id yet: Claude has not taken it");
  return item as UserItem & { uuid: string };
}

export function sourceOf(workspaceId: string, tabId: string, agent: ChatAgent): ChatSource {
  const source = tabSource(workspaceId, tabId, agent);
  if (!source) throw new UiRequestError(FAILURE.tabGone);
  return source;
}

export async function readSourceOf(
  workspaceId: string,
  tabId: string,
  runId: string | undefined,
): Promise<ChatSource> {
  if (runId === undefined) {
    const { agent } = await readableTab(workspaceId, tabId);
    return sourceOf(workspaceId, tabId, agent);
  }
  if (!agentTabController(workspaceId, tabId)) {
    throw new UiRequestError("that tab is not a Claude or Codex tab");
  }
  const source = await runSourceOf(workspaceId, tabId, runId);
  if (!source) throw new UiRequestError(`no session of run ${runId} to read`);
  return source;
}
