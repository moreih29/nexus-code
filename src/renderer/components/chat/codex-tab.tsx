import { useEffect, useMemo } from "react";
import { defaultProfileId } from "../../../shared/agent-profiles/profiles";
import { useNow } from "../../hooks/use-now";
import { useStableHandlers } from "../../hooks/use-stable-handlers";
import { codexTabController } from "../../services/chat/agent-tab";
import {
  codexCommandsListed,
  codexConfigCommandOf,
  parseCodexCommand,
} from "../../services/chat/codex/commands";
import {
  codexHistoryAvailable,
  codexHistoryBusy,
  codexServerVersion,
} from "../../services/chat/codex/history";
import {
  type CodexModel,
  originalsFor,
  withAskedCompaction,
} from "../../services/chat/codex/model";
import { runCodexCommand } from "../../services/chat/codex/run-command";
import { useLocalChatLinks } from "../../services/chat/local-chat-links";
import { usePlanCodexLimits } from "../../services/chat/plan-usage";
import { stopPrintRun } from "../../services/chat/print-runs";
import { jobToolStatuses } from "../../services/chat/running";
import { chatPanelOf } from "../../services/remote/chat-panel";
import type { CodexTabProps } from "../../state/stores/tabs";
import { panelSummaryCounts } from "../agent-view/remote-side-panel";
import { AgentTabFrame } from "./agent-tab-frame";
import { codexRateLimitOf } from "./chat-shell";
import { ChatSignedOutBanner } from "./chat-state-banner";
import { CodexDefaultsDialog } from "./codex-config-dialog";
import {
  CodexPlanModeButton,
  CodexTabPanel,
  codexMessageActions,
  codexSignIn,
  forkCodexFrom,
  useCodexMcpSignIn,
  useCodexUsageLine,
} from "./codex-tab-parts";
import { CodexSessionList } from "./session-list";
import { commandContextOf, composerCommand, type TypedCommand } from "./tab-commands";
import { type AgentTabViewProps, useAgentRows, useAgentTab, useTabAgents } from "./use-agent-tab";

const TAKEN_BY_TAB = new Set(["config"]);

function codexCommandOf(text: string): TypedCommand | null {
  const command = parseCodexCommand(text);
  return command && !TAKEN_BY_TAB.has(command.name) ? command : null;
}

export function CodexTabView(view: AgentTabViewProps<CodexTabProps>) {
  const { workspaceId, tabId, props, isVisible } = view;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the target is read once; the controller keeps the thread it moves on to
  const controller = useMemo(
    () => codexTabController(workspaceId, tabId, props),
    [workspaceId, tabId],
  );
  const tab = useAgentTab({ ...view, controller });
  const { t, state, steady, rootPath, isLocal, shell, bannerScope, lineReady: ready } = tab;
  const model = state.model as CodexModel;
  const { threadId, tasks, tools, running } = model;
  const profileId = props.profileId ?? defaultProfileId("codex");

  const { runRows, agents } = useAgentRows(tab);
  const tabAgents = useTabAgents(tab, agents);
  const { shown, showAgent, showCall } = tabAgents;
  const childId = shown && !shown.run ? shown.toolUseId : undefined;
  useEffect(() => {
    if (childId) void controller.loadSubagent(childId);
  }, [childId, controller]);

  const collaboration = !!model.collaborationPresets?.plan && !!model.collaborationPresets.default;
  const commands = useMemo(
    () => codexCommandsListed((name) => t(`chat.codex.commands.describe.${name}`), collaboration),
    [t, collaboration],
  );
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
    split: () => shell.place === "beside",
    changesOf: (path) => originalsFor(model.originals, [path]),
  });

  const plan = usePlanCodexLimits(workspaceId, profileId);
  const now = useNow(isVisible, 60_000);
  const rateLimit = useMemo(
    () => codexRateLimitOf(plan ?? model.rateLimits, now),
    [plan, model.rateLimits, now],
  );
  const panelData = useMemo(
    () =>
      shell.panelOpen || shell.place === "summary"
        ? chatPanelOf({ agent: "codex", title: "", chat: steady, plan: { codex: plan } })
        : undefined,
    [shell.panelOpen, shell.place, steady, plan],
  );
  const { signingIn, mcpSignIn } = useCodexMcpSignIn({ controller, model, ready, threadId });
  const runCommand = (command: TypedCommand) =>
    runCodexCommand(command, {
      ...commandContextOf(tab),
      controller,
      ...(props.profileId ? { profileId: props.profileId } : {}),
      openFileTab: local.links.openFileTab,
    });
  const stable = useStableHandlers({
    onCommand: composerCommand(tab, {
      configOf: codexConfigCommandOf,
      parse: codexCommandOf,
      run: runCommand,
    }),
    switchProfile: tab.switchProfile,
    continueInProfile: tab.continueInProfile,
  });
  const usageLine = useCodexUsageLine({
    workspaceId,
    profileId: props.profileId,
    visible: isVisible,
    model,
    use: tab.tabUse,
    onSwitch: stable.switchProfile,
    onContinue: stable.continueInProfile,
  });
  const historyBusy = codexHistoryBusy(state);
  const actions = codexHistoryAvailable(codexServerVersion(model, state.version))
    ? codexMessageActions(historyBusy, tab.rewind, (item) =>
        forkCodexFrom(controller, workspaceId, tabId, props.cwd, item),
      )
    : undefined;

  return (
    <AgentTabFrame
      tab={tab}
      tabAgents={tabAgents}
      local={local}
      summaryCounts={() => panelSummaryCounts(panelData, agents)}
      panel={(className) => (
        <CodexTabPanel
          className={className}
          workspaceId={workspaceId}
          tabId={tabId}
          controller={controller}
          model={model}
          steady={steady}
          cwd={model.cwd ?? props.cwd}
          rootPath={rootPath}
          location={tab.location}
          profileId={profileId}
          panelData={panelData}
          runs={runRows}
          ready={ready}
          threadId={threadId}
          isLocal={isLocal}
          isVisible={isVisible}
          historyBusy={historyBusy}
          signingIn={signingIn}
          mcpSignIn={mcpSignIn}
          showRun={showAgent}
          showCall={showCall}
          runCommand={runCommand}
          onStopRun={(runId) => void stopPrintRun(workspaceId, tabId, runId)}
        />
      )}
      onNew={() => controller.newThread()}
      onGoalStatus={(status) => controller.setGoalStatus(status)}
      conversationOnlyRewind
      signedOut={
        <ChatSignedOutBanner
          scope={bannerScope}
          status={{ agent: "codex", process: model.process, signedOut: model.signedOut }}
          onSignIn={() => codexSignIn(workspaceId, props.cwd, profileId, isLocal)}
          onCheck={() => void controller.refreshAccount()}
        />
      }
      transcript={{
        history: null,
        toolStatuses,
        actions,
        agentItems: childId ? (model.nativeTranscripts?.[childId] ?? []) : undefined,
        earlier:
          typeof model.history?.nextCursor === "string"
            ? { hasEarlier: true, loading: state.historyPage?.loading === true }
            : undefined,
      }}
      savedConversations={(query) =>
        query === undefined && state.phase !== "ready" ? null : (
          <CodexSessionList
            workspaceId={workspaceId}
            tabId={tabId}
            controller={controller}
            cwd={props.cwd}
            profileId={profileId}
            query={query}
            onClose={query === undefined ? undefined : () => tab.setResumeQuery(null)}
            onResume={(id, fromProfile, title) =>
              tab.resume(
                () => controller.resumeThread(id, title, fromProfile),
                query === undefined ? "empty" : "command",
              )
            }
          />
        )
      }
      waitingModel={withAskedCompaction(model, state.compactAskedAt)}
      rateLimit={rateLimit}
      aboveLimits={
        model.collaborationMode === "plan" &&
        collaboration && <CodexPlanModeButton runCommand={runCommand} />
      }
      composer={{ commands, onCommand: stable.onCommand, below: usageLine }}
    >
      <CodexDefaultsDialog
        source={controller}
        open={tab.config !== null}
        focus={tab.config?.focus}
        onClose={() => tab.setConfig(null)}
      />
    </AgentTabFrame>
  );
}
