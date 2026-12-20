import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { defaultProfileId } from "../../../shared/agent-profiles/profiles";
import { useNow } from "../../hooks/use-now";
import { codexTabHooks } from "../../services/chat/agent-tab";
import { pruneAttachmentsOnce } from "../../services/chat/attach-retention";
import { useStateBesideStream } from "../../services/chat/beside-stream";
import type { PermissionAnswer } from "../../services/chat/claude/controller";
import { codexCommandsListed } from "../../services/chat/codex/commands";
import { codexController } from "../../services/chat/codex/controller";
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
import type { PermissionRequest, UserItem } from "../../services/chat/model";
import { agentsOf } from "../../services/chat/panel";
import { usePlanCodexLimits } from "../../services/chat/plan-usage";
import {
  printRunRows,
  stopPrintRun,
  useAgentAsk,
  usePrintRuns,
} from "../../services/chat/print-runs";
import { relayedOf, withRelayed } from "../../services/chat/relayed";
import { useChatTab } from "../../services/chat/store";
import { ChatNotesProvider } from "../../services/notes/chat-notes";
import { chatPanelOf } from "../../services/remote/chat-panel";
import { dropAgentAsk } from "../../state/stores/agent-reveal";
import { useChatFontStyle } from "../../state/stores/chat-font";
import type { CodexTabProps } from "../../state/stores/tabs";
import { useWorkspace } from "../../state/stores/workspaces";
import { ProfileUsageChip, type TabUse } from "../agent-profiles/tab-profile";
import { panelSummaryCounts } from "../agent-view/remote-side-panel";
import { ConversationNoteChip } from "../notes/conversation-note-chip";
import { ChatAgentContext } from "./chat-agent";
import { ChatLinksContext } from "./chat-links";
import {
  ChatEmptyState,
  ChatRequestDock,
  ChatShell,
  codexRateLimitOf,
  LocalChatLook,
  showsEmptyChat,
  useChatPanelPlace,
  useShownAgent,
} from "./chat-shell";
import { ChatPhaseBanner, ChatSignedOutBanner } from "./chat-state-banner";
import { useInstructionsChip, useProfileActions } from "./chat-tab-actions";
import { CodexDefaultsDialog } from "./codex-config-dialog";
import {
  CodexComposerAbove,
  CodexPlanModeButton,
  CodexTabPanel,
  codexComposerCommand,
  codexMessageActions,
  codexSignIn,
  forkCodexFrom,
  useCodexMcpSignIn,
} from "./codex-tab-parts";
import { Composer } from "./composer";
import { ConversationParentChip } from "./conversation-tree";
import { closeGoalBar, GoalBar, useTabGoal } from "./goal-bar";
import { LimitResumeBanner, showsLimitResume } from "./limit-resume-banner";
import { type CallReveal, MessageList } from "./message-list";
import { PrintRunPane } from "./print-run-pane";
import { RateLimitBanner } from "./rate-limit-banner";
import { RewindDialog } from "./rewind-dialog";
import { surfaceChatSendError } from "./send-error";
import { CodexSessionList } from "./session-list";
import type { RemotePanelAsk, RemotePanelPart } from "./session-side-panel";
import { toolSummary } from "./tool-row";
import { TurnFailureBanner } from "./turn-failure-banner";
import { CodexUsageLine } from "./usage-line";

interface CodexTabViewProps {
  workspaceId: string;
  tabId: string;
  props: CodexTabProps;
  isVisible: boolean;
}

export function CodexTabView({ workspaceId, tabId, props, isVisible }: CodexTabViewProps) {
  const instructions = useInstructionsChip(workspaceId, tabId);
  const { t } = useTranslation();
  const rootPath = useWorkspace(workspaceId, (w) => w?.rootPath ?? "");
  const location = useWorkspace(workspaceId, (w) => w?.location);
  const isLocal = location?.kind === "local";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the target is read once; the controller keeps the thread it moves on to
  const controller = useMemo(
    () =>
      codexController(
        {
          workspaceId,
          tabId,
          cwd: props.cwd,
          threadId: props.threadId,
          ...(props.fork ? { fork: props.fork } : {}),
          ...(props.profileId ? { profileId: props.profileId } : {}),
          ...(props.chosen ? { chosen: props.chosen } : {}),
        },
        codexTabHooks(workspaceId, tabId),
      ),
    [workspaceId, tabId],
  );
  const state = useChatTab(workspaceId, tabId, isVisible);
  const bannerScope = ["chat", workspaceId, tabId, state.model.sessionId];
  const goal = useTabGoal(workspaceId, tabId);
  const model = state.model as CodexModel;
  const steady = useStateBesideStream(state);

  const opened = useRef(false);
  useEffect(() => {
    if (!isVisible || opened.current) return;
    opened.current = true;
    void controller.open();
    pruneAttachmentsOnce(workspaceId);
  }, [isVisible, controller, workspaceId]);

  const onAnswer = (request: PermissionRequest, answer: PermissionAnswer) => {
    void controller.answerPermission(request, answer).catch(surfaceChatSendError);
  };

  const printRuns = usePrintRuns(workspaceId, tabId, isVisible);
  const runs = useMemo(() => printRunRows(printRuns), [printRuns]);
  const agents = useMemo(() => [...agentsOf(steady.model), ...runs], [steady.model, runs]);
  const fontStyle = useChatFontStyle();
  const shell = useChatPanelPlace(tabId, isVisible);
  const { rootRef, place, panelOpen } = shell;
  const {
    shown,
    showAgent: showRun,
    onKeyDown,
  } = useShownAgent(agents, shell, () => dropAgentAsk(tabId));
  useAgentAsk(tabId, agents, showRun);
  const childId = shown && !shown.run ? shown.toolUseId : undefined;
  useEffect(() => {
    if (childId) void controller.loadSubagent(childId);
  }, [childId, controller]);

  const [panelAsk, setPanelAsk] = useState<RemotePanelAsk | null>(null);
  const askPanel = (part: RemotePanelPart) => {
    setPanelAsk((prev) => ({ part, seq: (prev?.seq ?? 0) + 1 }));
    shell.openPanel();
  };
  const [config, setConfig] = useState<{ focus?: string } | null>(null);
  const [resumeQuery, setResumeQuery] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const profileId = props.profileId ?? defaultProfileId("codex");
  const collaboration = !!model.collaborationPresets?.plan && !!model.collaborationPresets.default;
  const commands = useMemo(
    () => codexCommandsListed((name) => t(`chat.codex.commands.describe.${name}`), collaboration),
    [t, collaboration],
  );
  const resumeThread = (
    threadId: string,
    fromProfile: string,
    title: string,
    fail: (message: string) => void = setResumeError,
  ) => {
    setResumeQuery(null);
    setResumeError(null);
    void controller
      .resumeThread(threadId, title, fromProfile)
      .catch((err: Error) => fail(err.message));
  };
  const tabUse: TabUse = model.running
    ? "running"
    : model.items.length > 0
      ? "conversation"
      : "empty";
  const { switchProfile, continueInProfile, resumeFailed } = useProfileActions(controller, () => {
    setResumeQuery(null);
    setResumeError(null);
  });
  const { items: liveItems, tools: liveTools, agentItems, tasks } = model;
  const source = useMemo(
    () => ({ items: liveItems, tools: liveTools, agentItems }),
    [liveItems, liveTools, agentItems],
  );
  const { links, look, setLook } = useLocalChatLinks({
    workspaceId,
    tabId,
    cwd: props.cwd,
    rootPath,
    visible: isVisible,
    source,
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
      panelOpen || place === "summary"
        ? chatPanelOf({ agent: "codex", title: "", chat: steady, plan: { codex: plan } })
        : undefined,
    [panelOpen, place, steady, plan],
  );
  const [callReveal, setCallReveal] = useState<CallReveal | null>(null);
  const showCall = (toolUseId: string) => {
    showRun(null);
    setCallReveal((prev) => ({ toolUseId, seq: (prev?.seq ?? 0) + 1 }));
  };
  const ready = state.phase === "ready" && model.process === "running";
  const threadId = model.threadId;
  const { signingIn, mcpSignIn } = useCodexMcpSignIn({ controller, model, ready, threadId });
  const runCommand = (command: { name: string; args: string }) => {
    const { history, model } = state;
    return runCodexCommand(command, {
      controller,
      workspaceId,
      tabId,
      cwd: props.cwd,
      rootPath,
      ...(props.profileId ? { profileId: props.profileId } : {}),
      items: withRelayed(
        history ? [...history.items, ...model.items] : model.items,
        relayedOf(props),
      ),
      tools: history ? { ...history.tools, ...model.tools } : model.tools,
      summarize: (tool) => toolSummary(tool, props.cwd),
      openFileTab: links.openFileTab,
    });
  };
  const cwd = model.cwd ?? props.cwd;
  const historyBusy = codexHistoryBusy(state);
  const panel = (className: string) => (
    <CodexTabPanel
      className={className}
      workspaceId={workspaceId}
      tabId={tabId}
      controller={controller}
      model={model}
      steady={steady}
      cwd={cwd}
      rootPath={rootPath}
      location={location}
      profileId={profileId}
      panelData={panelData}
      runs={runs}
      panelAsk={panelAsk}
      ready={ready}
      threadId={threadId}
      isLocal={isLocal}
      isVisible={isVisible}
      historyBusy={historyBusy}
      signingIn={signingIn}
      mcpSignIn={mcpSignIn}
      showRun={showRun}
      showCall={showCall}
      runCommand={runCommand}
      onStopRun={(runId) => void stopPrintRun(workspaceId, tabId, runId)}
    />
  );

  const [rewinding, setRewinding] = useState<UserItem | null>(null);
  const historyAvailable = codexHistoryAvailable(codexServerVersion(model, state.version));
  const messageActions =
    historyAvailable && !shown
      ? codexMessageActions(historyBusy, setRewinding, (item) =>
          forkCodexFrom(controller, workspaceId, props.cwd, profileId, item),
        )
      : undefined;
  const view = (
    // biome-ignore lint/a11y/noStaticElementInteractions: ⌘[ and ⌘] step through the agents from anywhere in the tab
    <div
      ref={rootRef}
      className="chat-font relative flex h-full flex-col bg-background"
      style={fontStyle}
      data-testid="codex-tab"
      data-chat-drop
      onKeyDown={onKeyDown}
    >
      {rewinding && (
        <RewindDialog
          controller={controller}
          item={rewinding}
          cwd={props.cwd}
          conversationOnly
          onClose={() => setRewinding(null)}
        />
      )}
      <ChatPhaseBanner
        scope={bannerScope}
        status={{
          agent: "codex",
          process: state.model.process,
          phase: state.phase,
          error: state.error,
          version: state.version,
          exit: state.model.exit,
          phaseRevision: state.phaseRevision,
        }}
        onRestart={() => void controller.restart()}
        onRetry={() => void controller.open()}
        className="shrink-0 pt-1"
      />
      <ChatSignedOutBanner
        scope={bannerScope}
        status={{ agent: "codex", process: model.process, signedOut: model.signedOut }}
        onSignIn={() => codexSignIn(workspaceId, props.cwd, profileId, isLocal)}
        onCheck={() => void controller.refreshAccount()}
      />
      {props.openedBy && <ConversationParentChip opener={props.openedBy} />}
      <ConversationNoteChip />
      <ChatShell
        shell={shell}
        agents={agents}
        shown={shown}
        onShowAgent={showRun}
        summaryCounts={() => panelSummaryCounts(panelData, agents)}
        panel={panel}
      >
        {shown?.run ? (
          <PrintRunPane
            workspaceId={workspaceId}
            tabId={tabId}
            cwd={props.cwd}
            rootPath={rootPath}
            run={shown.run}
            visible={isVisible}
          />
        ) : (
          <MessageList
            workspaceId={workspaceId}
            tabId={tabId}
            cwd={props.cwd}
            rootPath={rootPath}
            history={null}
            model={state.model}
            actions={messageActions}
            items={childId ? (model.nativeTranscripts?.[childId] ?? []) : undefined}
            itemsDone={shown !== undefined && shown.status !== "running"}
            reveal={callReveal ?? undefined}
            moves={props.moves}
            relayed={relayedOf(props)}
            historyTruncated={!shown && state.truncated}
            older={
              !shown && typeof model.history?.nextCursor === "string"
                ? {
                    hasEarlier: true,
                    loading: state.historyPage?.loading === true,
                    load: () => void controller.loadEarlier().catch(surfaceChatSendError),
                  }
                : undefined
            }
            empty={
              !shown && showsEmptyChat(state.phase) ? (
                <ChatEmptyState
                  agent="codex"
                  cwd={props.cwd}
                  error={resumeError}
                  onDismissError={() => setResumeError(null)}
                >
                  {state.phase === "ready" && (
                    <CodexSessionList
                      workspaceId={workspaceId}
                      tabId={tabId}
                      controller={controller}
                      cwd={props.cwd}
                      profileId={profileId}
                      onResume={resumeThread}
                    />
                  )}
                </ChatEmptyState>
              ) : null
            }
          />
        )}
        <ChatRequestDock
          model={withAskedCompaction(model, state.compactAskedAt)}
          goal={
            goal && (
              <GoalBar
                tab={goal}
                onClear={() => controller.clearGoal()}
                onStatus={(status) => controller.setGoalStatus(status)}
                onClose={() => closeGoalBar(workspaceId, tabId, goal.goal)}
              />
            )
          }
          card={{ workspaceId, cwd: props.cwd, rootPath, onAnswer }}
          {...(shown ? { onToMain: () => showRun(null) } : {})}
        />
        {model.collaborationMode === "plan" && collaboration && (
          <CodexPlanModeButton runCommand={runCommand} />
        )}
        {showsLimitResume(props.limitResume) ? (
          <LimitResumeBanner workspaceId={workspaceId} tabId={tabId} record={props.limitResume} />
        ) : (
          <RateLimitBanner scope={bannerScope} limit={rateLimit} />
        )}
        <TurnFailureBanner
          scope={bannerScope}
          model={model}
          onRetry={(text) => controller.send(text)}
        />
        <Composer
          instructions={instructions}
          controller={controller}
          state={state}
          relayed={relayedOf(props)}
          local={isLocal}
          commands={commands}
          placeholder={shown ? t("chat.strip.input_to_main") : undefined}
          above={
            <CodexComposerAbove
              workspaceId={workspaceId}
              tabId={tabId}
              controller={controller}
              cwd={props.cwd}
              rootPath={rootPath}
              profileId={profileId}
              resumeQuery={resumeQuery}
              card={state.card}
              onCloseResume={() => setResumeQuery(null)}
              onResume={(threadId, profile, title) =>
                resumeThread(threadId, profile, title, resumeFailed)
              }
            />
          }
          below={
            <CodexUsageLine
              workspaceId={workspaceId}
              profileId={props.profileId}
              visible={isVisible}
              tokens={model.tokens}
              rateLimits={model.rateLimits}
              trailing={(compact) => (
                <ProfileUsageChip
                  agent="codex"
                  workspaceId={workspaceId}
                  profileId={props.profileId}
                  use={tabUse}
                  onSwitch={switchProfile}
                  onContinue={continueInProfile}
                  compact={compact}
                />
              )}
            />
          }
          onCommand={codexComposerCommand({
            controller,
            state,
            setConfigOpen: setConfig,
            setResumeQuery,
            askPanel,
            runCommand,
            t,
          })}
        />
      </ChatShell>
      <CodexDefaultsDialog
        source={controller}
        open={config !== null}
        focus={config?.focus}
        onClose={() => setConfig(null)}
      />
      <LocalChatLook
        workspaceId={workspaceId}
        tabId={tabId}
        rootPath={rootPath}
        rootRef={rootRef}
        look={look}
        setLook={setLook}
        local={isLocal}
        openFileTab={links.openFileTab}
        agent="codex"
        running={model.running}
      />
    </div>
  );
  return (
    <ChatAgentContext.Provider value="codex">
      <ChatNotesProvider
        workspaceId={workspaceId}
        tabId={tabId}
        agent="codex"
        session={props.threadId}
        visible={isVisible}
      >
        <ChatLinksContext.Provider value={links}>{view}</ChatLinksContext.Provider>
      </ChatNotesProvider>
    </ChatAgentContext.Provider>
  );
}
