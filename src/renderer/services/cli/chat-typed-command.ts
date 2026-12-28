import type { ChatCommand } from "../../../../packages/remote-protocol/src";
import type { RelaySender } from "../../../shared/chat/relay";
import { useAgentConversationsStore } from "../../state/stores/agent-conversations";
import { useCodexCommandsStore } from "../../state/stores/codex-commands";
import { useTabsStore } from "../../state/stores/tabs";
import type { AgentTabController } from "../chat/agent-tab";
import { commandNamed, typedCommandOf } from "../chat/app-commands";
import { goalCommandOf } from "../chat/codex/commands";
import { FAILURE } from "../chat/failure-text";
import { opensTurn, TYPED_COMMAND_KEY, type UserItem } from "../chat/model";
import { chatKey, useChatStore } from "../chat/store";
import { chatCommandsOf, runRemoteCommand } from "../remote/chat-commands";
import { whenReady } from "./chat-action-settings";
import { UiRequestError } from "./handler";

const TURN_START_MS = 10_000;

const STARTS_TURN: Readonly<Record<string, (args: string) => boolean>> = {
  compact: () => true,
  init: () => true,
  review: () => true,
  goal: (args) => {
    const goal = goalCommandOf(args);
    return goal.kind === "set" || (goal.kind === "status" && goal.status === "active");
  },
};

export interface RanCommand {
  name: string;
  message?: string;
  tabId?: string;
}

export async function commandsOfTab(
  workspaceId: string,
  tabId: string,
  target: AgentTabController,
): Promise<ChatCommand[]> {
  const key = chatKey(workspaceId, tabId);
  const model = useChatStore.getState().tabs[key]?.model;
  if (target.agent === "claude" && !model?.init && !model?.slashCommands) {
    await whenReady(workspaceId, tabId, target.agent).catch(() => {});
  }
  const chat = useChatStore.getState().tabs[key];
  if (!chat) throw new UiRequestError(FAILURE.tabGone);
  const collaboration =
    target.agent === "codex" && (await target.controller.availableCollaborationModes());
  return chatCommandsOf(target.agent, chat.model, collaboration);
}

function turnStarted(key: string, before: string | undefined): Promise<void> {
  const started = () => {
    const model = useChatStore.getState().tabs[key]?.model;
    return !model || model.running || model.turn?.id !== before;
  };
  if (started()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(done, TURN_START_MS);
    const stop = useChatStore.subscribe(() => {
      if (started()) done();
    });
  });
}

function typedItemsOf(key: string): UserItem[] {
  const items = useChatStore.getState().tabs[key]?.model.items ?? [];
  return items.filter(
    (item): item is UserItem => item.kind === "user" && item.key.startsWith(TYPED_COMMAND_KEY),
  );
}

export async function runCommandInTab(
  workspaceId: string,
  tabId: string,
  target: AgentTabController,
  name: string,
  args: string,
  from?: RelaySender,
): Promise<{ message?: string; card?: boolean; tabId?: string }> {
  const key = chatKey(workspaceId, tabId);
  const shown = new Set(typedItemsOf(key).map((item) => item.key));
  const before = useChatStore.getState().tabs[key]?.model.turn?.id;
  const chat = useChatStore.getState().tabs[key];
  const first = ![...(chat?.history?.items ?? []), ...(chat?.model.items ?? [])].some(opensTurn);
  const ran = await runRemoteCommand(workspaceId, tabId, target, name, args, from);
  if (target.agent === "codex" && STARTS_TURN[name]?.(args)) await turnStarted(key, before);
  if (from && target.agent === "codex") {
    target.controller.flushNow();
    const threadId = target.controller.currentThread();
    if (first && threadId && typedItemsOf(key).length > 0) {
      useAgentConversationsStore.getState().add(threadId);
    }
    for (const item of typedItemsOf(key)) {
      if (shown.has(item.key)) continue;
      if (threadId && item.at !== undefined) {
        useCodexCommandsStore.getState().setSender(threadId, item.at, from);
      }
      useTabsStore
        .getState()
        .addChatRelayed(workspaceId, tabId, { id: item.key, from, at: item.at ?? 0 });
    }
  }
  return ran;
}

export async function runTypedCommand(
  workspaceId: string,
  tabId: string,
  target: AgentTabController,
  text: string,
  held = false,
  from?: RelaySender,
): Promise<RanCommand | null> {
  const typed = typedCommandOf(text);
  if (!typed) return null;
  await target.controller.prepareSend();
  const command = commandNamed(await commandsOfTab(workspaceId, tabId, target), typed.name);
  if (!command || command.runs === "send") return null;
  if (command.runs === "settings") {
    throw new UiRequestError(
      `/${command.name} is set with chat set --${command.sets ?? command.name}`,
    );
  }
  if (held && target.controller.state.model.running) {
    throw new UiRequestError(`/${command.name} runs at once; it cannot wait for the turn to end`);
  }
  const { message, tabId: opened } = await runCommandInTab(
    workspaceId,
    tabId,
    target,
    command.name,
    typed.args,
    from,
  );
  return {
    name: command.name,
    ...(message ? { message } : {}),
    ...(opened ? { tabId: opened } : {}),
  };
}
