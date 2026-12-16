import { RELAYED_KEPT, withRelayedMessage } from "../../../shared/chat/relay";
import { MAX_CHAT_PEER_SUBMISSIONS, PROFILE_MOVES_KEPT } from "../../../shared/types/layout";
import type { Tab } from "./tab-types";
import type { TabsState } from "./tabs";

export function withTab(
  state: TabsState,
  workspaceId: string,
  tabId: string,
  change: (tab: Tab) => Tab,
): Pick<TabsState, "byWorkspace"> {
  const wsRecord = state.byWorkspace[workspaceId];
  const tab = wsRecord?.[tabId];
  if (!wsRecord || !tab) return state;
  const next = change(tab);
  if (next === tab) return state;
  return { byWorkspace: { ...state.byWorkspace, [workspaceId]: { ...wsRecord, [tabId]: next } } };
}

type ChatTabSetters = Pick<
  TabsState,
  | "setCodexThread"
  | "setChatProfile"
  | "setClaudeSession"
  | "setClaudeTarget"
  | "setChatMoves"
  | "setChatInstructions"
  | "setChatChosen"
  | "addChatPeerSubmission"
  | "addChatRelayed"
  | "setLimitResume"
  | "setChatAttachments"
>;

export function chatTabSetters(
  set: (change: (state: TabsState) => Pick<TabsState, "byWorkspace">) => void,
): ChatTabSetters {
  return {
    setCodexThread(workspaceId, tabId, threadId, temporary = false) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "codex") return tab;
          if (
            tab.props.threadId === threadId &&
            !tab.props.fork &&
            !!tab.props.temporaryThread === temporary
          )
            return tab;
          const { fork: _copied, temporaryThread: _temporary, ...props } = tab.props;
          return {
            ...tab,
            props: { ...props, threadId, ...(temporary ? { temporaryThread: true as const } : {}) },
          };
        }),
      );
    },

    setChatProfile(workspaceId, tabId, profileId) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude" && tab.type !== "codex") return tab;
          if (tab.props.profileId === profileId) return tab;
          const props = {
            cwd: tab.props.cwd,
            ...(tab.props.openedBy ? { openedBy: tab.props.openedBy } : {}),
            ...(tab.props.instructions !== undefined
              ? { instructions: tab.props.instructions }
              : {}),
            ...(profileId ? { profileId } : {}),
            ...(tab.props.relayed ? { relayed: tab.props.relayed } : {}),
            ...(tab.props.fromApp ? { fromApp: tab.props.fromApp } : {}),
            ...(tab.props.peerSubmissions ? { peerSubmissions: tab.props.peerSubmissions } : {}),
            ...(tab.type === "claude" && tab.props.chosen ? { chosen: tab.props.chosen } : {}),
          };
          return { ...tab, props } as Tab;
        }),
      );
    },

    setClaudeSession(workspaceId, tabId, sessionId) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude") return tab;
          if (tab.props.sessionId === sessionId && !tab.props.fork) return tab;
          const { fork: _copied, ...kept } = tab.props;
          return { ...tab, props: { ...kept, sessionId } };
        }),
      );
    },

    setClaudeTarget(workspaceId, tabId, { sessionId, fork }) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude") return tab;
          const { sessionId: _oldSession, fork: _oldFork, ...kept } = tab.props;
          return {
            ...tab,
            props: { ...kept, ...(sessionId ? { sessionId } : {}), ...(fork ? { fork } : {}) },
          };
        }),
      );
    },

    setChatMoves(workspaceId, tabId, moves) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude" && tab.type !== "codex") return tab;
          if (moves.length === 0 && !tab.props.moves) return tab;
          const { moves: _old, ...rest } = tab.props;
          const props =
            moves.length > 0 ? { ...rest, moves: moves.slice(-PROFILE_MOVES_KEPT) } : rest;
          return { ...tab, props } as Tab;
        }),
      );
    },

    setChatInstructions(workspaceId, tabId, instructions) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude" && tab.type !== "codex") return tab;
          if (tab.props.instructions === instructions) return tab;
          return { ...tab, props: { ...tab.props, instructions } } as Tab;
        }),
      );
    },

    setChatChosen(workspaceId, tabId, chosen) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude" && tab.type !== "codex") return tab;
          const before = tab.props.chosen;
          const empty = !chosen.model && !chosen.effort;
          if (empty) {
            if (!before) return tab;
            const { chosen: _forgotten, ...props } = tab.props;
            return { ...tab, props } as Tab;
          }
          const merged = { ...before, ...chosen };
          const same = merged.model === before?.model && merged.effort === before?.effort;
          return same ? tab : ({ ...tab, props: { ...tab.props, chosen: merged } } as Tab);
        }),
      );
    },

    addChatPeerSubmission(workspaceId, tabId, id, submission) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude" && tab.type !== "codex") return tab;
          const recent = Object.entries(tab.props.peerSubmissions ?? {}).slice(
            1 - MAX_CHAT_PEER_SUBMISSIONS,
          );
          const peerSubmissions = { ...Object.fromEntries(recent), [id]: submission };
          return { ...tab, props: { ...tab.props, peerSubmissions } } as Tab;
        }),
      );
    },

    addChatRelayed(workspaceId, tabId, record) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude" && tab.type !== "codex") return tab;
          if (record.from.kind === "app") {
            const { from: _app, ...message } = record;
            const kept = (tab.props.fromApp ?? []).filter((m) => m.id !== message.id);
            const fromApp = [...kept, message].slice(-RELAYED_KEPT);
            return { ...tab, props: { ...tab.props, fromApp } } as Tab;
          }
          const relayed = withRelayedMessage(tab.props.relayed, record);
          return { ...tab, props: { ...tab.props, relayed } } as Tab;
        }),
      );
    },

    setLimitResume(workspaceId, tabId, record) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude" && tab.type !== "codex") return tab;
          if (tab.props.limitResume === record) return tab;
          const { limitResume: _was, ...props } = tab.props;
          return { ...tab, props: record ? { ...props, limitResume: record } : props } as Tab;
        }),
      );
    },

    setChatAttachments(workspaceId, tabId, attachments) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "claude" && tab.type !== "codex") return tab;
          return { ...tab, props: { ...tab.props, attachments } } as Tab;
        }),
      );
    },
  };
}
