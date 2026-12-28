import { memo, type RefObject, useEffect, useMemo, useRef } from "react";
import type { ChatController } from "../../services/chat/claude/controller";
import { shownFailure } from "../../services/chat/failure-text";
import type { ChangesOf } from "../../services/chat/local-chat-links";
import type { AssistantItem, ChatModel, UserItem } from "../../services/chat/model";
import { revealTabById } from "../../services/chat/open-beside";
import { type AgentRow, agentTranscript, changedFilesOf } from "../../services/chat/panel";
import type { ChatTabState } from "../../services/chat/store";
import { useTerminalTwin } from "../../services/chat/terminal-twin";
import { openClaudeTab } from "../../state/operations/tabs";
import { useTabsStore } from "../../state/stores/tabs";
import { ProfileUsageChip } from "../agent-profiles/tab-profile";
import { showToast } from "../ui/toast";
import { draftAgain } from "./chat-tab-actions";
import type { MessageActions } from "./message-list";
import { TerminalTwinBanner } from "./terminal-twin-banner";
import { ClaudeUsageLine } from "./usage-line";
import type { UsageLineOptions } from "./use-agent-tab";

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
  onRewind,
  taskShower,
}: {
  controller: ChatController;
  state: ChatTabState;
  workspaceId: string;
  cwd: string;
  onRewind: (item: UserItem) => void;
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
      onRewind,
      onFork: (item) => forkFrom(controller, workspaceId, cwd, item),
      onBackground: (toolUseId) => backgroundCall(controller, toolUseId),
      waiting: new Set(asking.flatMap((p) => (p.toolUseId ? [p.toolUseId] : []))),
      taskShower: (item) => taskShower.current(item),
    }),
    [running, canFork, controller, workspaceId, cwd, asking, unverifiedStart, onRewind, taskShower],
  );
}

export function useClaudeUsageLine({
  workspaceId,
  profileId,
  visible,
  model,
  use,
  onSwitch,
  onContinue,
}: UsageLineOptions<ChatModel>) {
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

export const claudeChangesOf: ChangesOf = (path, tools) => {
  const before = changedFilesOf(tools).find((file) => file.path === path)?.before;
  return before !== undefined ? { [path]: before } : undefined;
};

export function backgroundCall(controller: ChatController, toolUseId: string): void {
  controller
    .backgroundTool(toolUseId)
    .catch((err: Error) => showToast({ kind: "error", message: shownFailure(err.message) }));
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
  draftAgain(workspaceId, tab.id, item);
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
