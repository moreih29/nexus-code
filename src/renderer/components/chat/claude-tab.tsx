import { useEffect, useMemo, useRef } from "react";
import { useStableHandlers } from "../../hooks/use-stable-handlers";
import { claudeTabController } from "../../services/chat/agent-tab";
import { parseAppCommand } from "../../services/chat/app-commands";
import { configCommandOf } from "../../services/chat/claude/config";
import {
  borrowedClaudeModels,
  useClaudeModelCatalog,
} from "../../services/chat/claude/model-catalog";
import { runAppCommand } from "../../services/chat/claude/run-command";
import { useLocalChatLinks } from "../../services/chat/local-chat-links";
import { jobsOf } from "../../services/chat/panel";
import { stopPrintRun } from "../../services/chat/print-runs";
import { jobToolStatuses } from "../../services/chat/running";
import { revealPart } from "../../services/chat/store";
import { openClaudeTab } from "../../state/operations/tabs";
import type { ClaudeTabProps } from "../../state/stores/tabs";
import { AgentTabFrame } from "./agent-tab-frame";
import {
  backgroundCall,
  claudeChangesOf,
  TwinBanner,
  useClaudeMessageActions,
  useClaudeUsageLine,
  useSessionName,
  useShownTranscript,
} from "./claude-tab-parts";
import { ConfigDialog } from "./config-dialog";
import type { MessageActions } from "./message-list";
import { SessionList } from "./session-list";
import { SidePanel } from "./side-panel";
import { summaryCountsOf } from "./summary-line";
import { commandContextOf, composerCommand } from "./tab-commands";
import { type AgentTabViewProps, useAgentRows, useAgentTab, useTabAgents } from "./use-agent-tab";

export function ClaudeTabView(view: AgentTabViewProps<ClaudeTabProps>) {
  const { workspaceId, tabId, props, isVisible } = view;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the target is read once; the controller keeps the session it moves on to
  const controller = useMemo(
    () => claudeTabController(workspaceId, tabId, props),
    [workspaceId, tabId],
  );
  const tab = useAgentTab({ ...view, controller });
  const { state, steady, rootPath, lineReady } = tab;
  const { model } = state;
  const modelCatalogKey =
    isVisible && !steady.model.init?.models.length ? controller.modelCatalogKey : undefined;
  const fallbackModels = useClaudeModelCatalog((catalog) =>
    modelCatalogKey ? borrowedClaudeModels(catalog, modelCatalogKey, controller.key) : undefined,
  );

  useEffect(() => {
    if (isVisible && lineReady) controller.refreshUsageLine();
  }, [controller, isVisible, lineReady]);
  useSessionName(controller, workspaceId, tabId);

  const { runRows, pastModel, agents } = useAgentRows(tab);
  const tabAgents = useTabAgents(tab, agents);
  const { shown, showAgent, showCall } = tabAgents;
  const shownTranscript = useShownTranscript(controller, model, pastModel, shown);

  const taskShower = useRef<NonNullable<MessageActions["taskShower"]>>(() => undefined);
  taskShower.current = (item) => {
    const task = model.tasks[item.taskId];
    const toolUseId = task?.toolUseId ?? item.toolUseId;
    if (toolUseId && agents.some((a) => a.toolUseId === toolUseId)) {
      return () => showAgent(toolUseId);
    }
    return task && jobsOf(model).includes(task)
      ? () => revealPart(controller.key, "jobs", item.taskId)
      : undefined;
  };
  const actions = useClaudeMessageActions({
    controller,
    state,
    workspaceId,
    cwd: props.cwd,
    onRewind: tab.rewind,
    taskShower,
  });

  const { tasks, tools, running } = model;
  const toolStatuses = useMemo(
    () => jobToolStatuses({ tasks, tools, running }),
    [tasks, tools, running],
  );
  const local = useLocalChatLinks({
    workspaceId,
    tabId,
    cwd: props.cwd,
    rootPath,
    visible: isVisible,
    source: tab.source,
    tasks,
    split: () => tab.shell.place === "beside",
    changesOf: claudeChangesOf,
  });
  const { links } = local;

  const stable = useStableHandlers({
    stopRun: (agentId: string) => void stopPrintRun(workspaceId, tabId, agentId),
    background: (toolUseId: string) => backgroundCall(controller, toolUseId),
    showAgent,
    showCall,
    forkSession: () => {
      const point = controller.forkPoint("", { before: false });
      if (point)
        openClaudeTab(workspaceId, {
          cwd: props.cwd,
          fork: { sessionId: point.sessionId },
          ...controller.inherited(),
        });
    },
    onCommand: composerCommand(tab, {
      configOf: configCommandOf,
      parse: (text) => parseAppCommand(text, model.init?.commands ?? model.slashCommands ?? []),
      run: (command) =>
        runAppCommand(command, {
          ...commandContextOf(tab),
          controller,
          openFileTab: links.openFileTab,
          openUrl: (url) => links.openUrl(url),
        }),
    }),
    switchProfile: tab.switchProfile,
    continueInProfile: tab.continueInProfile,
  });
  const usageLine = useClaudeUsageLine({
    workspaceId,
    profileId: props.profileId,
    visible: isVisible,
    model,
    use: tab.tabUse,
    onSwitch: stable.switchProfile,
    onContinue: stable.continueInProfile,
  });

  return (
    <AgentTabFrame
      tab={tab}
      tabAgents={tabAgents}
      local={local}
      summaryCounts={() => summaryCountsOf(model, runRows)}
      panel={(className) => (
        <SidePanel
          conversationTabId={isVisible ? tabId : undefined}
          controller={controller}
          state={steady}
          workspaceId={workspaceId}
          cwd={props.cwd}
          rootPath={rootPath}
          agents={agents}
          onStopRun={stable.stopRun}
          onShowAgent={stable.showAgent}
          onShowCall={stable.showCall}
          onBackground={stable.background}
          onForkSession={stable.forkSession}
          className={className}
        />
      )}
      onNew={() => controller.newSession()}
      transcript={{
        history: pastModel,
        toolStatuses,
        actions,
        agentItems: shownTranscript,
        earlier: state.historyPage,
      }}
      savedConversations={(query) => (
        <SessionList
          workspaceId={workspaceId}
          tabId={tabId}
          cwd={props.cwd}
          profileId={controller.profileId}
          query={query}
          exceptSessionId={controller.currentSession()}
          onClose={query === undefined ? undefined : () => tab.setResumeQuery(null)}
          onResume={(sessionId, profileId) =>
            tab.resume(
              () => controller.resumeSession(sessionId, profileId),
              query === undefined ? "empty" : "command",
            )
          }
        />
      )}
      rateLimit={model.rateLimit}
      belowFailure={
        isVisible &&
        model.sessionId && (
          <TwinBanner
            key={model.sessionId}
            workspaceId={workspaceId}
            tabId={tabId}
            sessionId={model.sessionId}
          />
        )
      }
      composer={{ fallbackModels, onCommand: stable.onCommand, below: usageLine }}
    >
      <ConfigDialog
        controller={controller}
        state={state}
        open={tab.config !== null}
        focus={tab.config?.focus}
        onClose={() => tab.setConfig(null)}
      />
    </AgentTabFrame>
  );
}
