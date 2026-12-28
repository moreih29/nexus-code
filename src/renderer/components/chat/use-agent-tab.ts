import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { pruneAttachmentsOnce } from "../../services/chat/attach-retention";
import { useStateBesideStream } from "../../services/chat/beside-stream";
import type { ChatController } from "../../services/chat/claude/controller";
import { historyForDisplay } from "../../services/chat/claude/history";
import type { CodexController } from "../../services/chat/codex/controller";
import type { PermissionAnswer } from "../../services/chat/controller/support";
import { openShownChat } from "../../services/chat/conversation-gone";
import { shownFailure } from "../../services/chat/failure-text";
import type { PermissionRequest, UserItem } from "../../services/chat/model";
import type { AgentRow } from "../../services/chat/panel";
import { agentsOf, joinAgents, pastAgentsOf } from "../../services/chat/panel";
import { printRunRows, useAgentAsk, usePrintRuns } from "../../services/chat/print-runs";
import { useChatTab } from "../../services/chat/store";
import { dropAgentAsk } from "../../state/stores/agent-reveal";
import { useChatFontStyle } from "../../state/stores/chat-font";
import type { ClaudeTabProps, CodexTabProps } from "../../state/stores/tabs";
import { useWorkspace } from "../../state/stores/workspaces";
import type { TabUse } from "../agent-profiles/tab-profile";
import { useChatPanelPlace, useShownAgent } from "./chat-shell";
import { useInstructionsChip, useProfileActions } from "./chat-tab-actions";
import { useTabGoal } from "./goal-bar";
import type { CallReveal } from "./message-list";
import { isPanelPart } from "./panel-ask";
import { surfaceChatSendError } from "./send-error";

interface Rewinding {
  item: UserItem;
  conversation: string | undefined;
  clears: number | undefined;
}

export interface AgentTabViewProps<Props extends ClaudeTabProps | CodexTabProps> {
  workspaceId: string;
  tabId: string;
  props: Props;
  isVisible: boolean;
}

export function useAgentTab<Controller extends ChatController | CodexController>({
  workspaceId,
  tabId,
  props,
  isVisible,
  controller,
}: AgentTabViewProps<ClaudeTabProps | CodexTabProps> & { controller: Controller }) {
  const { t } = useTranslation();
  const instructions = useInstructionsChip(workspaceId, tabId);
  const rootPath = useWorkspace(workspaceId, (w) => w?.rootPath ?? "");
  const location = useWorkspace(workspaceId, (w) => w?.location);
  const state = useChatTab(workspaceId, tabId, isVisible);
  const steady = useStateBesideStream(state);
  const goal = useTabGoal(workspaceId, tabId);
  const fontStyle = useChatFontStyle();
  const shell = useChatPanelPlace(tabId, isVisible);
  const { model, history, reveal } = state;

  const opened = useRef(false);
  useEffect(() => {
    if (!isVisible || opened.current) return;
    opened.current = true;
    void openShownChat(controller);
    pruneAttachmentsOnce(workspaceId);
  }, [isVisible, controller, workspaceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each ask once, where the panel then is
  useEffect(() => {
    if (reveal && isPanelPart(reveal.part)) shell.openPanel();
  }, [reveal?.seq]);

  const onAnswer = (request: PermissionRequest, answer: PermissionAnswer) => {
    void controller.answerPermission(request, answer).catch(surfaceChatSendError);
  };

  const [config, setConfig] = useState<{ focus?: string } | null>(null);
  const [resumeQuery, setResumeQuery] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const settleResume = () => {
    setResumeQuery(null);
    setResumeError(null);
  };
  const { switchProfile, continueInProfile, resumeFailed } = useProfileActions(
    controller,
    settleResume,
  );
  const resume = (run: () => Promise<void>, from: "empty" | "command") => {
    settleResume();
    run().catch((err: Error) =>
      (from === "empty" ? setResumeError : resumeFailed)(shownFailure(err.message)),
    );
  };

  const [rewinding, setRewinding] = useState<Rewinding | null>(null);
  if (
    rewinding &&
    (rewinding.conversation !== controller.conversationId() || rewinding.clears !== model.clears)
  )
    setRewinding(null);
  const rewind = useMemo(
    () => (item: UserItem) =>
      setRewinding({
        item,
        conversation: controller.conversationId(),
        clears: controller.model.clears,
      }),
    [controller],
  );

  const tabUse: TabUse = model.running
    ? "running"
    : (history?.items.length ?? 0) > 0 || model.items.length > 0
      ? "conversation"
      : "empty";

  const { items, tools, agentItems } = model;
  const source = useMemo(
    () => ({
      items: history ? [...history.items, ...items] : items,
      tools: history ? { ...history.tools, ...tools } : tools,
      agentItems,
    }),
    [history, items, tools, agentItems],
  );

  return {
    t,
    workspaceId,
    tabId,
    props,
    isVisible,
    controller,
    instructions,
    rootPath,
    location,
    isLocal: location?.kind === "local",
    state,
    steady,
    goal,
    fontStyle,
    shell,
    bannerScope: ["chat", workspaceId, tabId, model.sessionId],
    lineReady: state.phase === "ready" && model.process === "running",
    onAnswer,
    config,
    setConfig,
    resumeQuery,
    setResumeQuery,
    resumeError,
    setResumeError,
    resume,
    switchProfile,
    continueInProfile,
    rewinding: rewinding?.item ?? null,
    rewind,
    closeRewind: () => setRewinding(null),
    tabUse,
    source,
  };
}

export interface UsageLineOptions<Model> {
  workspaceId: string;
  profileId: string | undefined;
  visible: boolean;
  model: Model;
  use: TabUse;
  onSwitch: (profileId: string) => void;
  onContinue: (profileId: string) => Promise<boolean>;
}

export type AgentTab = ReturnType<typeof useAgentTab>;

export function useAgentRows({ workspaceId, tabId, isVisible, state }: AgentTab) {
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

export function useTabAgents(tab: AgentTab, agents: AgentRow[]) {
  const { tabId, shell } = tab;
  const { shown, showAgent, onKeyDown } = useShownAgent(agents, shell, () => dropAgentAsk(tabId));
  useAgentAsk(tabId, agents, showAgent);
  const [callAsk, setCallAsk] = useState<CallReveal | null>(null);
  const showCall = (toolUseId: string) => {
    showAgent(null);
    setCallAsk((prev) => ({ toolUseId, seq: (prev?.seq ?? 0) + 1 }));
  };
  return { agents, shown, showAgent, onKeyDown, callAsk: shown ? null : callAsk, showCall };
}

export type TabAgents = ReturnType<typeof useTabAgents>;
