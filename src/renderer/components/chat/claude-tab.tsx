import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStableHandlers } from "../../hooks/use-stable-handlers";
import { claudeTabHooks } from "../../services/chat/agent-tab";
import { pruneAttachmentsOnce } from "../../services/chat/attach-retention";
import { useStateBesideStream } from "../../services/chat/beside-stream";
import { chatController, type PermissionAnswer } from "../../services/chat/claude/controller";
import {
  borrowedClaudeModels,
  useClaudeModelCatalog,
} from "../../services/chat/claude/model-catalog";
import { useLocalChatLinks } from "../../services/chat/local-chat-links";
import type { PermissionRequest, UserItem } from "../../services/chat/model";
import { jobsOf } from "../../services/chat/panel";
import { stopPrintRun, useAgentAsk } from "../../services/chat/print-runs";
import { relayedOf } from "../../services/chat/relayed";
import { jobToolStatuses } from "../../services/chat/running";
import { type RevealPart, revealPart, useChatTab } from "../../services/chat/store";
import { ChatNotesProvider } from "../../services/notes/chat-notes";
import { openClaudeTab } from "../../state/operations/tabs";
import { dropAgentAsk } from "../../state/stores/agent-reveal";
import { useChatFontStyle } from "../../state/stores/chat-font";
import type { ClaudeTabProps } from "../../state/stores/tabs";
import { useWorkspace } from "../../state/stores/workspaces";
import type { TabUse } from "../agent-profiles/tab-profile";
import { ConversationNoteChip } from "../notes/conversation-note-chip";
import { showToast } from "../ui/toast";
import { ChatLinksContext } from "./chat-links";
import {
  ChatEmptyState,
  ChatRequestDock,
  ChatShell,
  LocalChatLook,
  showsEmptyChat,
  useChatPanelPlace,
  useShownAgent,
} from "./chat-shell";
import { ChatPhaseBanner } from "./chat-state-banner";
import { useInstructionsChip, useProfileActions } from "./chat-tab-actions";
import {
  backgroundCall,
  ClaudeComposerAbove,
  claudeChangesOf,
  claudeComposerCommand,
  TwinBanner,
  useClaudeAgents,
  useClaudeMessageActions,
  useClaudeUsageLine,
  useSessionName,
  useShownTranscript,
} from "./claude-tab-parts";
import { Composer } from "./composer";
import { ConfigDialog } from "./config-dialog";
import { ConversationParentChip } from "./conversation-tree";
import { closeGoalBar, GoalBar, useTabGoal } from "./goal-bar";
import { LimitResumeBanner, showsLimitResume } from "./limit-resume-banner";
import { type CallReveal, type MessageActions, MessageList } from "./message-list";
import { PrintRunPane } from "./print-run-pane";
import { RateLimitBanner } from "./rate-limit-banner";
import { RewindDialog } from "./rewind-dialog";
import { surfaceChatSendError } from "./send-error";
import { SessionList } from "./session-list";
import { SidePanel } from "./side-panel";
import { summaryCountsOf } from "./summary-line";
import { TurnFailureBanner } from "./turn-failure-banner";

interface ClaudeTabViewProps {
  workspaceId: string;
  tabId: string;
  props: ClaudeTabProps;
  isVisible: boolean;
}

const PANEL_PARTS: ReadonlySet<RevealPart> = new Set(["context", "usage", "mcp", "status", "jobs"]);

export function ClaudeTabView({ workspaceId, tabId, props, isVisible }: ClaudeTabViewProps) {
  const instructions = useInstructionsChip(workspaceId, tabId);
  const { t } = useTranslation();
  const rootPath = useWorkspace(workspaceId, (w) => w?.rootPath ?? "");
  const isLocal = useWorkspace(workspaceId, (w) => w?.location.kind === "local");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the target is read once; the controller keeps the session it moves on to
  const controller = useMemo(
    () =>
      chatController(
        {
          workspaceId,
          tabId,
          cwd: props.cwd,
          sessionId: props.sessionId,
          fork: props.fork,
          ...(props.profileId ? { profileId: props.profileId } : {}),
          ...(props.moves ? { moves: props.moves } : {}),
          ...(props.chosen ? { chosen: props.chosen } : {}),
        },
        claudeTabHooks(workspaceId, tabId),
      ),
    [workspaceId, tabId],
  );
  const state = useChatTab(workspaceId, tabId, isVisible);
  const bannerScope = ["chat", workspaceId, tabId, state.model.sessionId];
  const steady = useStateBesideStream(state);
  const modelCatalogKey =
    isVisible && !steady.model.init?.models.length ? controller.modelCatalogKey : undefined;
  const fallbackModels = useClaudeModelCatalog((catalog) =>
    modelCatalogKey ? borrowedClaudeModels(catalog, modelCatalogKey, controller.key) : undefined,
  );
  const goal = useTabGoal(workspaceId, tabId);

  const lineReady = state.phase === "ready" && state.model.process === "running";
  useEffect(() => {
    if (isVisible && lineReady) controller.refreshUsageLine();
  }, [controller, isVisible, lineReady]);

  const opened = useRef(false);
  useEffect(() => {
    if (!isVisible || opened.current) return;
    opened.current = true;
    void controller.open();
    pruneAttachmentsOnce(workspaceId);
  }, [isVisible, controller, workspaceId]);

  useSessionName(controller, workspaceId, tabId);

  const [resumeError, setResumeError] = useState<string | null>(null);
  const resumeSession = (
    sessionId: string,
    profileId?: string,
    fail: (message: string) => void = setResumeError,
  ) => {
    setResumeError(null);
    void controller.resumeSession(sessionId, profileId).catch((err: Error) => fail(err.message));
  };
  const tabUse: TabUse = state.model.running
    ? "running"
    : (state.history?.items.length ?? 0) > 0 || state.model.items.length > 0
      ? "conversation"
      : "empty";
  const { switchProfile, continueInProfile, resumeFailed } = useProfileActions(controller, () =>
    setResumeError(null),
  );

  const onAnswer = (request: PermissionRequest, answer: PermissionAnswer) => {
    void controller.answerPermission(request, answer).catch(surfaceChatSendError);
  };

  const [rewinding, setRewinding] = useState<{
    item: UserItem;
    sessionId: string | undefined;
    clears: number | undefined;
  } | null>(null);
  if (
    rewinding &&
    (rewinding.sessionId !== controller.currentSession() || rewinding.clears !== state.model.clears)
  ) {
    setRewinding(null);
  }
  const running = state.model.running;
  const taskShower = useRef<NonNullable<MessageActions["taskShower"]>>(() => undefined);
  const actions = useClaudeMessageActions({
    controller,
    state,
    workspaceId,
    cwd: props.cwd,
    setRewinding,
    taskShower,
  });

  const fontStyle = useChatFontStyle();
  const shell = useChatPanelPlace(tabId, isVisible);
  const { rootRef } = shell;
  const reveal = state.reveal;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each ask once, where the panel then is
  useEffect(() => {
    if (reveal && PANEL_PARTS.has(reveal.part)) shell.openPanel();
  }, [reveal?.seq]);

  const { runRows, pastModel, agents } = useClaudeAgents(workspaceId, tabId, isVisible, state);
  const { shown, showAgent, onKeyDown } = useShownAgent(agents, shell, () => dropAgentAsk(tabId));
  const shownTranscript = useShownTranscript(controller, state.model, pastModel, shown);
  useAgentAsk(tabId, agents, showAgent);
  taskShower.current = (item) => {
    const task = state.model.tasks[item.taskId];
    const toolUseId = task?.toolUseId ?? item.toolUseId;
    if (toolUseId && agents.some((a) => a.toolUseId === toolUseId)) {
      return () => showAgent(toolUseId);
    }
    return task && jobsOf(state.model).includes(task)
      ? () => revealPart(controller.key, "jobs", item.taskId)
      : undefined;
  };
  const [callAsk, setCallAsk] = useState<CallReveal | null>(null);
  const showCall = (toolUseId: string) => {
    showAgent(null);
    setCallAsk((prev) => ({ toolUseId, seq: (prev?.seq ?? 0) + 1 }));
  };

  const history = state.history;
  const { items: liveItems, tools: liveTools, tasks } = state.model;
  const toolStatuses = useMemo(
    () => jobToolStatuses({ tasks, tools: liveTools, running }),
    [tasks, liveTools, running],
  );
  const source = useMemo(
    () => ({
      items: history ? [...history.items, ...liveItems] : liveItems,
      tools: history ? { ...history.tools, ...liveTools } : liveTools,
      agentItems: state.model.agentItems,
    }),
    [history, liveItems, liveTools, state.model.agentItems],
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
    changesOf: claudeChangesOf,
  });

  const [config, setConfig] = useState<{ focus?: string } | null>(null);
  const [resumeQuery, setResumeQuery] = useState<string | null>(null);

  const runCommand = claudeComposerCommand({
    controller,
    state,
    workspaceId,
    tabId,
    cwd: props.cwd,
    rootPath,
    relayed: relayedOf(props),
    links,
    setConfig,
    setResumeQuery,
    t,
  });

  const forkSession = () => {
    const point = controller.forkPoint("", { before: false });
    if (point) {
      openClaudeTab(workspaceId, {
        cwd: props.cwd,
        fork: { sessionId: point.sessionId },
        ...controller.inherited(),
      });
    }
  };
  const stable = useStableHandlers({
    stopRun: (agentId: string) => void stopPrintRun(workspaceId, tabId, agentId),
    background: (toolUseId: string) => backgroundCall(controller, toolUseId),
    showAgent,
    showCall,
    forkSession,
    runCommand,
    switchProfile,
    continueInProfile,
  });
  const panel = (className: string) => (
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
  );
  const usageLine = useClaudeUsageLine({
    workspaceId,
    profileId: props.profileId,
    visible: isVisible,
    model: state.model,
    use: tabUse,
    onSwitch: stable.switchProfile,
    onContinue: stable.continueInProfile,
  });

  const view = (
    // biome-ignore lint/a11y/noStaticElementInteractions: ⌘[ and ⌘] step through the agents from anywhere in the tab
    <div
      ref={rootRef}
      className="chat-font relative flex h-full flex-col bg-background"
      style={fontStyle}
      data-testid="claude-tab"
      data-chat-drop
      onKeyDown={onKeyDown}
    >
      <ChatPhaseBanner
        scope={bannerScope}
        status={{
          agent: "claude",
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
      {props.openedBy && <ConversationParentChip opener={props.openedBy} />}
      <ConversationNoteChip />
      <ChatShell
        shell={shell}
        agents={agents}
        shown={shown}
        onShowAgent={showAgent}
        summaryCounts={() => summaryCountsOf(state.model, runRows)}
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
            history={pastModel}
            model={state.model}
            toolStatuses={toolStatuses}
            actions={shown ? undefined : actions}
            items={shownTranscript}
            itemsDone={shown !== undefined && shown.status !== "running"}
            reveal={shown ? null : callAsk}
            moves={props.moves}
            relayed={relayedOf(props)}
            historyTruncated={!shown && state.truncated}
            older={
              !shown && state.historyPage
                ? {
                    ...state.historyPage,
                    load: () =>
                      void controller
                        .loadEarlier()
                        .catch((error: Error) =>
                          showToast({ kind: "error", message: error.message }),
                        ),
                  }
                : undefined
            }
            empty={
              !shown && showsEmptyChat(state.phase) ? (
                <ChatEmptyState
                  agent="claude"
                  cwd={props.cwd}
                  error={resumeError}
                  onDismissError={() => setResumeError(null)}
                >
                  <SessionList
                    workspaceId={workspaceId}
                    tabId={tabId}
                    cwd={props.cwd}
                    profileId={controller.profileId}
                    onResume={(sessionId, profileId) => resumeSession(sessionId, profileId)}
                  />
                </ChatEmptyState>
              ) : null
            }
          />
        )}
        <ChatRequestDock
          model={state.model}
          goal={
            goal && (
              <GoalBar
                tab={goal}
                onClear={() => controller.clearGoal()}
                onClose={() => closeGoalBar(workspaceId, tabId, goal.goal)}
              />
            )
          }
          card={{ workspaceId, cwd: props.cwd, rootPath, onAnswer }}
          {...(shown ? { onToMain: () => showAgent(null) } : {})}
        />
        {showsLimitResume(props.limitResume) ? (
          <LimitResumeBanner workspaceId={workspaceId} tabId={tabId} record={props.limitResume} />
        ) : (
          <RateLimitBanner scope={bannerScope} limit={state.model.rateLimit} />
        )}
        <TurnFailureBanner
          scope={bannerScope}
          model={state.model}
          onRetry={(text) => controller.send(text)}
        />
        {isVisible && state.model.sessionId && (
          <TwinBanner
            key={state.model.sessionId}
            workspaceId={workspaceId}
            tabId={tabId}
            sessionId={state.model.sessionId}
          />
        )}
        <Composer
          instructions={instructions}
          controller={controller}
          state={steady}
          fallbackModels={fallbackModels}
          relayed={relayedOf(props)}
          local={isLocal}
          placeholder={shown ? t("chat.strip.input_to_main") : undefined}
          above={
            <ClaudeComposerAbove
              workspaceId={workspaceId}
              tabId={tabId}
              controller={controller}
              cwd={props.cwd}
              rootPath={rootPath}
              resumeQuery={resumeQuery}
              card={state.card}
              onCloseResume={() => setResumeQuery(null)}
              onResume={(sessionId, profileId) => {
                setResumeQuery(null);
                resumeSession(sessionId, profileId, resumeFailed);
              }}
            />
          }
          onCommand={stable.runCommand}
          below={usageLine}
        />
      </ChatShell>
      <RewindDialog
        controller={controller}
        item={rewinding?.item ?? null}
        cwd={props.cwd}
        onClose={() => setRewinding(null)}
      />
      <ConfigDialog
        controller={controller}
        state={state}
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
        agent="claude"
        running={state.model.running}
      />
    </div>
  );
  return (
    <ChatNotesProvider
      workspaceId={workspaceId}
      tabId={tabId}
      agent="claude"
      session={props.sessionId}
      visible={isVisible}
    >
      <ChatLinksContext.Provider value={links}>{view}</ChatLinksContext.Provider>
    </ChatNotesProvider>
  );
}
