import type { ComponentProps, ReactNode } from "react";
import type { useLocalChatLinks } from "../../services/chat/local-chat-links";
import type { ChatItem, ChatModel, RateLimitInfo } from "../../services/chat/model";
import { relayedOf } from "../../services/chat/relayed";
import { ChatNotesProvider } from "../../services/notes/chat-notes";
import { ConversationNoteChip } from "../notes/conversation-note-chip";
import { ChatAgentContext } from "./chat-agent";
import { ChatLinksContext } from "./chat-links";
import {
  ChatEmptyState,
  ChatRequestDock,
  ChatShell,
  LocalChatLook,
  showsEmptyChat,
} from "./chat-shell";
import { ChatPhaseBanner, phaseStatusOf } from "./chat-state-banner";
import { CommandCardView } from "./command-card";
import { Composer } from "./composer";
import { ConversationParentChip } from "./conversation-tree";
import { closeGoalBar, GoalBar } from "./goal-bar";
import { LimitResumeBanner, showsLimitResume } from "./limit-resume-banner";
import { type MessageActions, MessageList } from "./message-list";
import { PrintRunPane } from "./print-run-pane";
import { RateLimitBanner } from "./rate-limit-banner";
import { RewindDialog } from "./rewind-dialog";
import { surfaceChatSendError } from "./send-error";
import type { SummaryCounts } from "./summary-line";
import { TurnFailureBanner } from "./turn-failure-banner";
import type { AgentTab, TabAgents } from "./use-agent-tab";

interface FrameProps {
  tab: AgentTab;
  tabAgents: TabAgents;
  local: ReturnType<typeof useLocalChatLinks>;
  summaryCounts: () => SummaryCounts;
  panel: (className: string) => ReactNode;
  onNew: () => Promise<void>;
  onGoalStatus?: (status: "active" | "paused") => Promise<void>;
  conversationOnlyRewind?: boolean;
  signedOut?: ReactNode;
  transcript: {
    history: ChatModel | null;
    toolStatuses: ComponentProps<typeof MessageList>["toolStatuses"];
    actions: MessageActions | undefined;
    agentItems: ChatItem[] | undefined;
    earlier: { hasEarlier: boolean; loading: boolean } | undefined;
  };
  savedConversations: (query?: string) => ReactNode;
  waitingModel?: ChatModel;
  rateLimit: RateLimitInfo | undefined;
  aboveLimits?: ReactNode;
  belowFailure?: ReactNode;
  composer: Pick<
    ComponentProps<typeof Composer>,
    "commands" | "fallbackModels" | "onCommand" | "below"
  >;
  children?: ReactNode;
}

export function AgentTabFrame({
  tab,
  tabAgents,
  local,
  summaryCounts,
  panel,
  onNew,
  onGoalStatus,
  conversationOnlyRewind,
  signedOut,
  transcript,
  savedConversations,
  waitingModel,
  rateLimit,
  aboveLimits,
  belowFailure,
  composer,
  children,
}: FrameProps) {
  const { t, workspaceId, tabId, props, isVisible, controller, rootPath, isLocal } = tab;
  const { state, steady, goal, shell, bannerScope } = tab;
  const { agents, shown, showAgent, onKeyDown, callAsk } = tabAgents;
  const { links, look, setLook } = local;
  const { agent } = controller;
  const { cwd } = props;
  const { earlier } = transcript;
  const relayed = relayedOf(props);
  const place = { workspaceId, tabId, cwd, rootPath };

  const messages = shown?.run ? (
    <PrintRunPane {...place} run={shown.run} visible={isVisible} />
  ) : (
    <MessageList
      {...place}
      history={transcript.history}
      model={state.model}
      toolStatuses={transcript.toolStatuses}
      actions={shown ? undefined : transcript.actions}
      items={transcript.agentItems}
      itemsDone={shown !== undefined && shown.status !== "running"}
      reveal={callAsk}
      moves={props.moves}
      relayed={relayed}
      historyTruncated={!shown && state.truncated}
      older={
        !shown && earlier
          ? { ...earlier, load: () => void controller.loadEarlier().catch(surfaceChatSendError) }
          : undefined
      }
      empty={
        !shown && showsEmptyChat(state.phase) ? (
          <ChatEmptyState
            agent={agent}
            cwd={cwd}
            error={tab.resumeError}
            onDismissError={() => tab.setResumeError(null)}
          >
            {savedConversations()}
          </ChatEmptyState>
        ) : null
      }
    />
  );

  const shownAbove =
    tab.resumeQuery !== null ? (
      savedConversations(tab.resumeQuery)
    ) : state.card ? (
      <CommandCardView
        card={state.card}
        workspaceId={workspaceId}
        cwd={cwd}
        rootPath={rootPath}
        onClose={() => controller.closeCard()}
      />
    ) : null;

  const above = shownAbove && (
    <div className="app-scrollbar flex max-h-[max(3rem,calc(100cqh-9rem))] flex-col overflow-y-auto">
      {shownAbove}
    </div>
  );

  const view = (
    // biome-ignore lint/a11y/noStaticElementInteractions: ⌘[ and ⌘] step through the agents from anywhere in the tab
    <div
      ref={shell.rootRef}
      className="chat-font relative flex h-full flex-col bg-background"
      style={tab.fontStyle}
      data-testid={`${agent}-tab`}
      data-chat-drop
      onKeyDown={onKeyDown}
    >
      <ChatPhaseBanner
        scope={bannerScope}
        status={phaseStatusOf(agent, state)}
        onRestart={() => void controller.restart().catch(surfaceChatSendError)}
        onRetry={() => void controller.open()}
        onNew={() => void onNew().catch(() => {})}
        className="shrink-0 pt-1"
      />
      {signedOut}
      {props.openedBy && <ConversationParentChip opener={props.openedBy} />}
      <ConversationNoteChip />
      <ChatShell
        shell={shell}
        agents={agents}
        shown={shown}
        onShowAgent={showAgent}
        summaryCounts={summaryCounts}
        panel={panel}
      >
        {messages}
        <ChatRequestDock
          model={waitingModel ?? state.model}
          goal={
            goal && (
              <GoalBar
                tab={goal}
                onClear={() => controller.clearGoal()}
                onStatus={onGoalStatus}
                onClose={() => closeGoalBar(workspaceId, tabId, goal.goal)}
              />
            )
          }
          card={{ workspaceId, cwd, rootPath, onAnswer: tab.onAnswer }}
          {...(shown ? { onToMain: () => showAgent(null) } : {})}
        />
        {aboveLimits}
        {showsLimitResume(props.limitResume) ? (
          <LimitResumeBanner workspaceId={workspaceId} tabId={tabId} record={props.limitResume} />
        ) : (
          <RateLimitBanner scope={bannerScope} limit={rateLimit} />
        )}
        <TurnFailureBanner
          scope={bannerScope}
          model={state.model}
          onRetry={(text) => controller.send(text)}
        />
        {belowFailure}
        <Composer
          {...composer}
          instructions={tab.instructions}
          controller={controller}
          state={steady}
          relayed={relayed}
          local={isLocal}
          placeholder={shown ? t("chat.strip.input_to_main") : undefined}
          above={above}
        />
      </ChatShell>
      <RewindDialog
        controller={controller}
        item={tab.rewinding}
        cwd={cwd}
        conversationOnly={conversationOnlyRewind}
        onClose={tab.closeRewind}
      />
      {children}
      <LocalChatLook
        workspaceId={workspaceId}
        tabId={tabId}
        rootPath={rootPath}
        rootRef={shell.rootRef}
        look={look}
        setLook={setLook}
        local={isLocal}
        openFileTab={links.openFileTab}
        agent={agent}
        running={state.model.running}
      />
    </div>
  );
  return (
    <ChatAgentContext.Provider value={agent}>
      <ChatNotesProvider
        workspaceId={workspaceId}
        tabId={tabId}
        agent={agent}
        session={"threadId" in props ? props.threadId : (props as { sessionId?: string }).sessionId}
        visible={isVisible}
      >
        <ChatLinksContext.Provider value={links}>{view}</ChatLinksContext.Provider>
      </ChatNotesProvider>
    </ChatAgentContext.Provider>
  );
}
