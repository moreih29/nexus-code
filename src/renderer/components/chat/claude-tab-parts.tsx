import type { TFunction } from "i18next";
import { memo, type RefObject, useEffect, useMemo, useRef } from "react";
import type { RelayedMessage } from "../../../shared/chat/relay";
import { parseAppCommand, revealOf } from "../../services/chat/app-commands";
import { configCommandOf } from "../../services/chat/claude/config";
import type { ChatController } from "../../services/chat/claude/controller";
import { historyForDisplay } from "../../services/chat/claude/history";
import { runAppCommand } from "../../services/chat/claude/run-command";
import type { ChangesOf, useLocalChatLinks } from "../../services/chat/local-chat-links";
import type { AssistantItem, ChatModel, UserItem } from "../../services/chat/model";
import { revealTabById } from "../../services/chat/open-beside";
import {
  type AgentRow,
  agentsOf,
  agentTranscript,
  changedFilesOf,
  joinAgents,
  pastAgentsOf,
} from "../../services/chat/panel";
import { printRunRows, usePrintRuns } from "../../services/chat/print-runs";
import { withRelayed } from "../../services/chat/relayed";
import {
  type ChatTabState,
  type ComposerDraft,
  chatKey,
  revealPart,
  useChatStore,
} from "../../services/chat/store";
import { useTerminalTwin } from "../../services/chat/terminal-twin";
import { openClaudeTab } from "../../state/operations/tabs";
import { useTabsStore } from "../../state/stores/tabs";
import { ProfileUsageChip, type TabUse } from "../agent-profiles/tab-profile";
import { showToast } from "../ui/toast";
import { CommandCardView } from "./command-card";
import type { MessageActions } from "./message-list";
import { SessionList } from "./session-list";
import { TerminalTwinBanner } from "./terminal-twin-banner";
import { toolSummary } from "./tool-row";
import { ClaudeUsageLine } from "./usage-line";

export interface Rewinding {
  item: UserItem;
  sessionId: string | undefined;
  clears: number | undefined;
}

export function useSessionName(controller: ChatController, workspaceId: string, tabId: string) {
  const customTitle = useTabsStore((s) => s.byWorkspace[workspaceId]?.[tabId]?.customTitle);
  const named = useRef(customTitle);
  useEffect(() => {
    controller.keepName(customTitle);
    if (customTitle === named.current) return;
    named.current = customTitle;
    if (customTitle) void controller.renameSession(customTitle).catch(() => {});
  }, [customTitle, controller]);
}

export function useClaudeMessageActions({
  controller,
  state,
  workspaceId,
  cwd,
  setRewinding,
  taskShower,
}: {
  controller: ChatController;
  state: ChatTabState;
  workspaceId: string;
  cwd: string;
  setRewinding: (rewinding: Rewinding) => void;
  taskShower: RefObject<NonNullable<MessageActions["taskShower"]>>;
}): MessageActions {
  const running = state.model.running;
  const canFork = controller.forkPoint("", { before: false }) !== null;
  const asking = state.model.permissions;
  const unverifiedStart = controller.unverifiedHistoryStart();
  return useMemo<MessageActions>(
    () => ({
      running,
      canFork,
      canForkItem: (item) =>
        !!item.uuid &&
        (item.kind !== "user" || (item.state === "taken" && item.uuid !== unverifiedStart)),
      canRewindItem: (item) =>
        item.state === "taken" && !!item.uuid && item.uuid !== unverifiedStart,
      onRewind: (item) =>
        setRewinding({
          item,
          sessionId: controller.currentSession(),
          clears: controller.state.model.clears,
        }),
      onFork: (item) => forkFrom(controller, workspaceId, cwd, item),
      onBackground: (toolUseId) => backgroundCall(controller, toolUseId),
      waiting: new Set(asking.flatMap((p) => (p.toolUseId ? [p.toolUseId] : []))),
      taskShower: (item) => taskShower.current(item),
    }),
    [
      running,
      canFork,
      controller,
      workspaceId,
      cwd,
      asking,
      unverifiedStart,
      setRewinding,
      taskShower,
    ],
  );
}

export function claudeComposerCommand({
  controller,
  state,
  workspaceId,
  tabId,
  cwd,
  rootPath,
  relayed,
  links,
  setConfig,
  setResumeQuery,
  t,
}: {
  controller: ChatController;
  state: ChatTabState;
  workspaceId: string;
  tabId: string;
  cwd: string;
  rootPath: string;
  relayed: readonly RelayedMessage[] | undefined;
  links: ReturnType<typeof useLocalChatLinks>["links"];
  setConfig: (config: { focus?: string }) => void;
  setResumeQuery: (query: string) => void;
  t: TFunction;
}): (text: string) => boolean {
  return (text) => {
    const opened = configCommandOf(text);
    if (opened) {
      setConfig(opened);
      return true;
    }
    const part = revealOf(text);
    if (part) {
      revealPart(controller.key, part);
      return true;
    }
    const command = parseAppCommand(
      text,
      state.model.init?.commands ?? state.model.slashCommands ?? [],
    );
    if (!command) return false;
    if (command.name === "resume") {
      if (state.model.running) {
        showToast({ kind: "warning", message: t("chat.commands.resume_busy") });
      } else setResumeQuery(command.args);
      return true;
    }
    const { history, model } = state;
    runAppCommand(command, {
      controller,
      workspaceId,
      tabId,
      cwd,
      rootPath,
      items: withRelayed(history ? [...history.items, ...model.items] : model.items, relayed),
      tools: history ? { ...history.tools, ...model.tools } : model.tools,
      summarize: (tool) => toolSummary(tool, cwd),
      openFileTab: links.openFileTab,
      openUrl: (url) => links.openUrl(url),
    }).catch((err: Error) => showToast({ kind: "error", message: err.message }));
    return true;
  };
}

export function useClaudeUsageLine({
  workspaceId,
  profileId,
  visible,
  model,
  use,
  onSwitch,
  onContinue,
}: {
  workspaceId: string;
  profileId: string | undefined;
  visible: boolean;
  model: ChatModel;
  use: TabUse;
  onSwitch: (profileId: string) => void;
  onContinue: (profileId: string) => Promise<boolean>;
}) {
  const { contextUsage, usage } = model;
  return useMemo(
    () => (
      <ClaudeUsageLine
        workspaceId={workspaceId}
        profileId={profileId}
        visible={visible}
        contextUsage={contextUsage}
        usage={usage}
        trailing={(compact) => (
          <ProfileUsageChip
            agent="claude"
            workspaceId={workspaceId}
            profileId={profileId}
            use={use}
            onSwitch={onSwitch}
            onContinue={onContinue}
            compact={compact}
          />
        )}
      />
    ),
    [workspaceId, profileId, visible, contextUsage, usage, use, onSwitch, onContinue],
  );
}

export function ClaudeComposerAbove({
  workspaceId,
  tabId,
  controller,
  cwd,
  rootPath,
  resumeQuery,
  card,
  onCloseResume,
  onResume,
}: {
  workspaceId: string;
  tabId: string;
  controller: ChatController;
  cwd: string;
  rootPath: string;
  resumeQuery: string | null;
  card: ChatTabState["card"];
  onCloseResume: () => void;
  onResume: (sessionId: string, profileId?: string) => void;
}) {
  if (resumeQuery !== null) {
    return (
      <SessionList
        workspaceId={workspaceId}
        tabId={tabId}
        cwd={cwd}
        profileId={controller.profileId}
        query={resumeQuery}
        exceptSessionId={controller.currentSession()}
        onClose={onCloseResume}
        onResume={onResume}
      />
    );
  }
  if (!card) return null;
  return (
    <CommandCardView
      card={card}
      workspaceId={workspaceId}
      cwd={cwd}
      rootPath={rootPath}
      onClose={() => controller.closeCard()}
    />
  );
}

export const claudeChangesOf: ChangesOf = (path, tools) => {
  const before = changedFilesOf(tools).find((file) => file.path === path)?.before;
  return before !== undefined ? { [path]: before } : undefined;
};

export function backgroundCall(controller: ChatController, toolUseId: string): void {
  controller
    .backgroundTool(toolUseId)
    .catch((err: Error) => showToast({ kind: "error", message: err.message }));
}

export function forkFrom(
  controller: ChatController,
  workspaceId: string,
  cwd: string,
  item: UserItem | AssistantItem,
): void {
  if (!item.uuid) return;
  const user = item.kind === "user";
  const fork = controller.forkPoint(item.uuid, { before: user });
  if (!fork && !user) return;
  const tab = openClaudeTab(workspaceId, {
    cwd,
    ...(fork ? { fork } : {}),
    ...controller.inherited(),
  });
  if (user) {
    const draft: ComposerDraft = { text: item.text, images: item.images, nonce: Date.now() };
    useChatStore.getState().update(chatKey(workspaceId, tab.id), (prev) => ({ ...prev, draft }));
  }
}

export const TwinBanner = memo(function TwinBanner({
  workspaceId,
  tabId,
  sessionId,
}: {
  workspaceId: string;
  tabId: string;
  sessionId: string;
}) {
  const twin = useTerminalTwin(workspaceId, tabId, sessionId);
  return (
    <TerminalTwinBanner
      scope={["chat-terminal-twin", workspaceId, tabId, sessionId]}
      twin={twin}
      onShow={() => {
        if (twin) revealTabById(workspaceId, twin);
      }}
    />
  );
});

export function useClaudeAgents(
  workspaceId: string,
  tabId: string,
  isVisible: boolean,
  state: ChatTabState,
) {
  const printRuns = usePrintRuns(workspaceId, tabId, isVisible);
  const runRows = useMemo(() => printRunRows(printRuns), [printRuns]);
  const pastHistory = state.history;
  const pastModel = useMemo(
    () => (pastHistory ? historyForDisplay(pastHistory) : null),
    [pastHistory],
  );
  const { tasks: agentTasks, tools: agentTools, agentItems, items: agentCalls } = state.model;
  const pastAgents = useMemo(() => (pastModel ? pastAgentsOf(pastModel) : []), [pastModel]);
  const liveAgents = useMemo(
    () => agentsOf({ tasks: agentTasks, tools: agentTools, agentItems, items: agentCalls }),
    [agentTasks, agentTools, agentItems, agentCalls],
  );
  const agents = useMemo(
    () => joinAgents(pastAgents, liveAgents, runRows),
    [pastAgents, liveAgents, runRows],
  );
  return { runRows, pastModel, agents };
}

export function useShownTranscript(
  controller: ChatController,
  model: ChatModel,
  pastModel: ChatModel | null,
  shown: AgentRow | undefined,
) {
  const { agentItems } = model;
  const pastAgentItems = pastModel?.agentItems;
  const shownWrote = shown
    ? (agentItems[shown.toolUseId] ?? pastAgentItems?.[shown.toolUseId])
    : undefined;
  const shownTranscript = useMemo(
    () =>
      shown && !shown.run
        ? agentTranscript(
            { agentItems: shownWrote ? { [shown.toolUseId]: shownWrote } : {} },
            shown,
          )
        : undefined,
    [shown, shownWrote],
  );
  const unread =
    shown && !shown.run && shown.status !== "running" && !shownWrote ? shown.toolUseId : null;
  useEffect(() => {
    if (unread) void controller.loadSubagent(unread);
  }, [controller, unread]);
  return shownTranscript;
}
