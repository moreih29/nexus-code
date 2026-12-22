import {
  type AgentProfiles,
  isDefaultProfileId,
  profileOf,
} from "../../../shared/agent-profiles/profiles";
import {
  mergeAgentInstructions,
  workspaceInstructionTarget,
} from "../../../shared/chat/instructions";
import type { RelaySender, TerminalOpener } from "../../../shared/chat/relay";
import { createLogger } from "../../../shared/log/renderer";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import { openClaudeTab, openCodexTab } from "../../state/operations/tabs";
import {
  currentSessionInstructions,
  rememberSessionInstructions,
  useAgentInstructionsStore,
} from "../../state/stores/agent-instructions";
import { useAgentProfilesStore } from "../../state/stores/agent-profiles";
import { useMovedConversationsStore } from "../../state/stores/moved-conversations";
import { type ClaudeTabProps, type CodexTabProps, useTabsStore } from "../../state/stores/tabs";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import { notesApi } from "../notes/api";
import { tabLinkTarget } from "../notes/conversation";
import { liveAnswerOf } from "../notes/live-answer";
import { type ChatController, type ChatTabHooks, chatController } from "./claude/controller";
import { type CodexController, type CodexTabHooks, codexController } from "./codex/controller";
import type { AgentHooks, AgentTarget } from "./controller/support";
import type { ChatModel } from "./model";
import { relayedOf } from "./relayed";
import { clipTitle, titleOf } from "./tab-title";
import { sendFirstMessage } from "./transport/submission";
import { reportTurnError } from "./turn-errors";

const log = createLogger("note-links");

function syncNoteLinks(workspaceId: string, tabId: string): void {
  const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
  if (tab?.type !== "claude" && tab?.type !== "codex") return;
  void notesApi
    .updateLinksForTab({ ...tabLinkTarget(workspaceId, tab), agent: tab.type })
    .catch((error) => log.warn(`Linked conversation not updated: ${String(error)}`));
}

function saveLiveAnswer(workspaceId: string, tabId: string, model: ChatModel): void {
  const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
  if (tab?.type !== "claude" && tab?.type !== "codex") return;
  const snapshot = liveAnswerOf(model);
  if (!snapshot) return;
  const { session, profileId } = tabLinkTarget(workspaceId, tab);
  void notesApi
    .updateLiveAnswer({ workspaceId, tabId, profileId, session, agent: tab.type }, snapshot)
    .catch((error) => log.warn(`Live note card not updated: ${String(error)}`));
}

function rememberCopy(from: string, to: string, at: number): void {
  useMovedConversationsStore.getState().add({ from, to, at });
}

function commonHooks(workspaceId: string, tabId: string, agent: ChatAgent) {
  const tabs = () => useTabsStore.getState();
  return {
    instructions: (conversationId) =>
      currentSessionInstructions(workspaceId, tabId, conversationId),
    onCopied: rememberCopy,
    onFirstMessage: (text) => tabs().setProcessTitle(workspaceId, tabId, titleOf(text)),
    onTitle: (title) => {
      tabs().setProcessTitle(workspaceId, tabId, clipTitle(title));
      syncNoteLinks(workspaceId, tabId);
    },
    onProfile: (profileId) =>
      tabs().setChatProfile(
        workspaceId,
        tabId,
        isDefaultProfileId(profileId) ? undefined : profileId,
      ),
    onMoves: (moves) => tabs().setChatMoves(workspaceId, tabId, moves),
    onRelayed: (record) => tabs().addChatRelayed(workspaceId, tabId, record),
    onChosen: (chosen) => tabs().setChatChosen(workspaceId, tabId, chosen),
    onTurnEnd: (model) => {
      saveLiveAnswer(workspaceId, tabId, model);
      reportTurnError(agent, model.lastResult);
    },
  } satisfies AgentHooks;
}

function claudeTabHooks(workspaceId: string, tabId: string): ChatTabHooks {
  const tabs = () => useTabsStore.getState();
  const claudeProps = () => {
    const tab = tabs().byWorkspace[workspaceId]?.[tabId];
    return tab?.type === "claude" ? tab.props : undefined;
  };
  return {
    ...commonHooks(workspaceId, tabId, "claude"),
    mergedInstructions: (profileId, session) =>
      mergeAgentInstructions(
        useAgentInstructionsStore.getState().config,
        agentInstructionTarget(workspaceId, "claude", profileId, session),
      ),
    onSession: (sessionId) => {
      rememberSessionInstructions(workspaceId, tabId, sessionId);
      tabs().setClaudeSession(workspaceId, tabId, sessionId);
      syncNoteLinks(workspaceId, tabId);
    },
    onTarget: (target) => {
      if (target.sessionId) rememberSessionInstructions(workspaceId, tabId, target.sessionId);
      tabs().setClaudeTarget(workspaceId, tabId, target);
      if (target.sessionId) syncNoteLinks(workspaceId, tabId);
    },
    onRename: (title) => tabs().renameTab(workspaceId, tabId, title),
    relayedFrom: (id) => relayedOf(claudeProps() ?? {})?.find((record) => record.id === id)?.from,
    onPeerWritten: (id) => {
      const submission = claudeProps()?.peerSubmissions?.[id];
      if (submission)
        tabs().addChatPeerSubmission(workspaceId, tabId, id, { ...submission, written: true });
    },
  };
}

function codexTabHooks(workspaceId: string, tabId: string): CodexTabHooks {
  return {
    ...commonHooks(workspaceId, tabId, "codex"),
    onThread: (threadId, temporary) => {
      rememberSessionInstructions(workspaceId, tabId, threadId);
      useTabsStore.getState().setCodexThread(workspaceId, tabId, threadId, temporary);
      syncNoteLinks(workspaceId, tabId);
    },
  };
}

function targetOf(
  workspaceId: string,
  tabId: string,
  { cwd, profileId, moves, chosen }: ClaudeTabProps | CodexTabProps,
): AgentTarget {
  return {
    workspaceId,
    tabId,
    cwd,
    ...(profileId ? { profileId } : {}),
    ...(moves ? { moves } : {}),
    ...(chosen ? { chosen } : {}),
  };
}

export function claudeTabController(
  workspaceId: string,
  tabId: string,
  props: ClaudeTabProps,
): ChatController {
  const { sessionId, fork } = props;
  return chatController(
    { ...targetOf(workspaceId, tabId, props), sessionId, fork },
    claudeTabHooks(workspaceId, tabId),
  );
}

export function codexTabController(
  workspaceId: string,
  tabId: string,
  props: CodexTabProps,
): CodexController {
  const { threadId, fork } = props;
  return codexController(
    { ...targetOf(workspaceId, tabId, props), threadId, fork },
    codexTabHooks(workspaceId, tabId),
  );
}

export function instructionProfileOf(
  config: AgentProfiles,
  agent: ChatAgent,
  id: string | undefined,
) {
  const profile = profileOf(config, agent, id);
  return id && id !== profile.id ? { ...profile, id, name: id } : profile;
}

export function agentInstructionTarget(
  workspaceId: string,
  agent: ChatAgent,
  profileId?: string,
  session?: string,
) {
  const { workspaces } = useWorkspacesStore.getState();
  const workspace = workspaceInstructionTarget(
    workspaces.find(({ id }) => id === workspaceId),
    workspaces,
  );
  const profile = instructionProfileOf(useAgentProfilesStore.getState().config, agent, profileId);
  return { agent, profile, workspace, session };
}

export type AgentTabController =
  | { readonly agent: "claude"; readonly controller: ChatController }
  | { readonly agent: "codex"; readonly controller: CodexController };

export function agentTabController(workspaceId: string, tabId: string): AgentTabController | null {
  const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
  if (tab?.type === "claude")
    return { agent: "claude", controller: claudeTabController(workspaceId, tabId, tab.props) };
  if (tab?.type === "codex")
    return { agent: "codex", controller: codexTabController(workspaceId, tabId, tab.props) };
  return null;
}

export function startAgentTab(
  workspaceId: string,
  tabId: string,
  message: string,
  from?: RelaySender,
): void {
  const text = message.trim();
  const target = agentTabController(workspaceId, tabId);
  if (text === "" || !target) return;
  void sendFirstMessage(workspaceId, tabId, target, text, from).catch(() => {});
}

export function openAgentTab(
  workspaceId: string,
  agent: ChatAgent,
  cwd: string,
  message: string,
  profileId?: string,
  from?: RelaySender,
  openedBy?: TerminalOpener,
): string {
  const props = { cwd, ...(profileId ? { profileId } : {}), ...(openedBy ? { openedBy } : {}) };
  const { id: tabId } =
    agent === "claude" ? openClaudeTab(workspaceId, props) : openCodexTab(workspaceId, props);
  startAgentTab(workspaceId, tabId, message, from);
  return tabId;
}
