import { create } from "zustand";
import { killSession } from "@/services/terminal/pty-client";
import type { RelayedMessage } from "../../../shared/chat/relay";
import type {
  ChatAttachments,
  ChatChosen,
  LimitResume,
  ProfileMove,
} from "../../../shared/types/layout";
import type { PeerSubmission } from "../../services/chat/transport/submission";
import { registerWorkspaceCleanup } from "../workspace-cleanup";
import { defaultTitle, nextTerminalTitle } from "./tab-titles";

import {
  type CreateTabArgs,
  computeDisplayTitle,
  type DiffTabProps,
  type EditorTabProps,
  type Tab,
} from "./tab-types";
import { chatTabSetters, withTab } from "./tabs-chat";
import {
  recordTerminalDeathForAggregate,
  releaseTerminalDeathFromAggregate,
  useTerminalDeathStore,
} from "./terminal-deaths";

export { defaultTitle, restoredTitles } from "./tab-titles";
export type {
  BrowserTab,
  BrowserTabProps,
  ClaudeTab,
  ClaudeTabProps,
  CodexTab,
  CodexTabProps,
  CreateTabArgs,
  DiffTab,
  DiffTabProps,
  EditorTab,
  EditorTabProps,
  GitCommitTab,
  GitCommitTabProps,
  NoteTab,
  NoteTabProps,
  Tab,
  TabBase,
  TerminalTab,
  TerminalTabProps,
  UntitledTab,
  UntitledTabProps,
} from "./tab-types";

export interface TabsState {
  byWorkspace: Record<string, Record<string, Tab>>;
  createTab: (workspaceId: string, args: CreateTabArgs, isPreview?: boolean) => Tab;
  removeTab: (workspaceId: string, tabId: string) => void;
  renameTab: (workspaceId: string, tabId: string, title: string) => void;
  setProcessTitle: (workspaceId: string, tabId: string, title: string | null) => void;
  setTerminalDead: (workspaceId: string, tabId: string, dead: boolean) => void;
  killTerminalSessions: (workspaceId: string, tabIds: readonly string[]) => void;
  closeAllForWorkspace: (workspaceId: string) => void;
  promoteFromPreview: (workspaceId: string, tabId: string) => void;
  replacePreviewTab: (
    workspaceId: string,
    tabId: string,
    props: EditorTabProps,
    title: string,
  ) => void;
  replaceCommitPreviewTab: (workspaceId: string, tabId: string, sha: string, title: string) => void;
  retargetEditorTab: (workspaceId: string, tabId: string, filePath: string) => void;
  retargetWorkingDiffTab: (workspaceId: string, tabId: string, relPath: string) => void;
  replaceDiffPreviewTab: (
    workspaceId: string,
    tabId: string,
    props: DiffTabProps,
    title: string,
  ) => void;
  togglePin: (workspaceId: string, tabId: string) => void;
  setViewMode: (workspaceId: string, tabId: string, mode: "raw" | "preview") => void;
  replaceUntitledWithEditor: (
    workspaceId: string,
    tabId: string,
    props: EditorTabProps,
    title: string,
  ) => void;
  setBrowserLastUrl: (workspaceId: string, tabId: string, lastUrl: string) => void;
  setClaudeSession: (workspaceId: string, tabId: string, sessionId: string) => void;
  setClaudeTarget: (
    workspaceId: string,
    tabId: string,
    target: {
      sessionId?: string;
      fork?: { sessionId: string; at?: string; title?: string; profileId?: string };
    },
  ) => void;
  setChatMoves: (workspaceId: string, tabId: string, moves: readonly ProfileMove[]) => void;
  setChatInstructions: (
    workspaceId: string,
    tabId: string,
    instructions: string | undefined,
  ) => void;
  setChatChosen: (workspaceId: string, tabId: string, chosen: ChatChosen) => void;
  addChatPeerSubmission: (
    workspaceId: string,
    tabId: string,
    id: string,
    submission: PeerSubmission,
  ) => void;
  addChatRelayed: (workspaceId: string, tabId: string, record: RelayedMessage) => void;
  setLimitResume: (workspaceId: string, tabId: string, record: LimitResume | undefined) => void;
  setChatAttachments: (workspaceId: string, tabId: string, attachments: ChatAttachments) => void;
  setCodexThread: (
    workspaceId: string,
    tabId: string,
    threadId: string,
    temporary?: boolean,
  ) => void;
  setChatProfile: (workspaceId: string, tabId: string, profileId: string | undefined) => void;
}

function deadTerminalIdsForWorkspace(workspaceId: string): Set<string> {
  const tabs = useTabsStore.getState().byWorkspace[workspaceId] ?? {};
  const ids = new Set<string>();
  for (const tab of Object.values(tabs)) {
    if (tab.type === "terminal" && tab.props.dead) {
      ids.add(tab.id);
    }
  }
  return ids;
}

export const useTabsStore = create<TabsState>((set, get) => {
  registerWorkspaceCleanup((id) => {
    get().closeAllForWorkspace(id);
  });

  return {
    byWorkspace: {},

    createTab(workspaceId, args, isPreview = false) {
      const dt =
        args.type === "terminal"
          ? nextTerminalTitle(get().byWorkspace[workspaceId])
          : defaultTitle(args);
      const base = {
        id: (args.type === "browser" && args.id) || crypto.randomUUID(),
        ...((args.type === "terminal" || args.type === "claude" || args.type === "codex") &&
        args.props.openedBy
          ? { openedAt: performance.timeOrigin + performance.now() }
          : {}),
        title: dt,
        defaultTitle: dt,
        isPreview,
        isPinned: false,
      };
      let tab: Tab;
      if (args.type === "editor") {
        tab = { ...base, type: "editor", props: args.props };
      } else if (args.type === "editor.diff") {
        tab = { ...base, type: "editor.diff", props: args.props };
      } else if (args.type === "git.commit") {
        tab = { ...base, type: "git.commit", props: args.props };
      } else if (args.type === "untitled") {
        tab = { ...base, type: "untitled", props: args.props };
      } else if (args.type === "browser") {
        tab = { ...base, type: "browser", props: args.props };
      } else if (args.type === "note") {
        tab = { ...base, type: "note", props: args.props };
      } else if (args.type === "claude") {
        tab = { ...base, type: "claude", props: args.props };
      } else if (args.type === "codex") {
        tab = { ...base, type: "codex", props: args.props };
      } else {
        tab = { ...base, type: "terminal", props: args.props };
      }
      set((state) => ({
        byWorkspace: {
          ...state.byWorkspace,
          [workspaceId]: {
            ...(state.byWorkspace[workspaceId] ?? {}),
            [tab.id]: tab,
          },
        },
      }));
      return tab;
    },

    removeTab(workspaceId, tabId) {
      const tab = get().byWorkspace[workspaceId]?.[tabId];
      set((state) => {
        const wsRecord = state.byWorkspace[workspaceId];
        if (!wsRecord || !(tabId in wsRecord)) return state;
        const next = { ...wsRecord };
        delete next[tabId];
        return {
          byWorkspace: {
            ...state.byWorkspace,
            [workspaceId]: next,
          },
        };
      });
      if (tab?.type === "terminal" && tab.props.dead) {
        releaseTerminalDeathFromAggregate(
          workspaceId,
          tabId,
          deadTerminalIdsForWorkspace(workspaceId),
        );
      }
    },

    renameTab(workspaceId, tabId, title) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          const trimmed = title.trim();
          const nextCustom = trimmed === "" ? undefined : trimmed;
          const nextDisplay = computeDisplayTitle({
            defaultTitle: tab.defaultTitle,
            customTitle: nextCustom,
            processTitle: tab.processTitle,
          });
          if (nextCustom === tab.customTitle && nextDisplay === tab.title) return tab;
          return { ...tab, customTitle: nextCustom, title: nextDisplay };
        }),
      );
    },

    setProcessTitle(workspaceId, tabId, title) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          const trimmed = title === null ? "" : title.trim();
          const nextProcess = trimmed === "" ? undefined : trimmed;
          const nextDisplay = computeDisplayTitle({
            defaultTitle: tab.defaultTitle,
            customTitle: tab.customTitle,
            processTitle: nextProcess,
          });
          if (nextProcess === tab.processTitle && nextDisplay === tab.title) return tab;
          return { ...tab, processTitle: nextProcess, title: nextDisplay };
        }),
      );
    },

    setTerminalDead(workspaceId, tabId, dead) {
      const existingTab = get().byWorkspace[workspaceId]?.[tabId];
      const shouldRecordDeath = existingTab?.type === "terminal" && !existingTab.props.dead && dead;
      const shouldReleaseDeath =
        existingTab?.type === "terminal" && Boolean(existingTab.props.dead) && !dead;

      set((state) =>
        withTab(state, workspaceId, tabId, (tab) =>
          tab.type !== "terminal" || Boolean(tab.props.dead) === dead
            ? tab
            : {
                ...tab,
                props: { ...tab.props, dead },
                processTitle: undefined,
                title: computeDisplayTitle({
                  defaultTitle: tab.defaultTitle,
                  customTitle: tab.customTitle,
                }),
              },
        ),
      );

      if (shouldRecordDeath) {
        recordTerminalDeathForAggregate(workspaceId, tabId, () =>
          deadTerminalIdsForWorkspace(workspaceId),
        );
      } else if (shouldReleaseDeath) {
        releaseTerminalDeathFromAggregate(
          workspaceId,
          tabId,
          deadTerminalIdsForWorkspace(workspaceId),
        );
      }
    },

    promoteFromPreview(workspaceId, tabId) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) =>
          tab.isPreview ? { ...tab, isPreview: false } : tab,
        ),
      );
    },

    replacePreviewTab(workspaceId, tabId, props, title) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "editor") return tab;
          return {
            ...tab,
            props,
            title,
            defaultTitle: title,
            customTitle: undefined,
            processTitle: undefined,
            isPreview: true,
          };
        }),
      );
    },

    retargetEditorTab(workspaceId, tabId, filePath) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "editor" || tab.props.filePath === filePath) return tab;
          const nextDefault = defaultTitle({ type: "editor", props: { ...tab.props, filePath } });
          return {
            ...tab,
            props: { ...tab.props, filePath },
            defaultTitle: nextDefault,
            title: computeDisplayTitle({
              defaultTitle: nextDefault,
              customTitle: tab.customTitle,
              processTitle: tab.processTitle,
            }),
          };
        }),
      );
    },

    retargetWorkingDiffTab(workspaceId, tabId, relPath) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "editor.diff" || tab.props.rightRef !== "WORKING") return tab;
          if (tab.props.relPath === relPath) return tab;
          const props = { ...tab.props, relPath };
          const nextDefault = defaultTitle({ type: "editor.diff", props });
          return {
            ...tab,
            props,
            defaultTitle: nextDefault,
            title: computeDisplayTitle({
              defaultTitle: nextDefault,
              customTitle: tab.customTitle,
              processTitle: tab.processTitle,
            }),
          };
        }),
      );
    },

    replaceDiffPreviewTab(workspaceId, tabId, props, title) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "editor.diff") return tab;
          return {
            ...tab,
            props,
            title,
            defaultTitle: title,
            customTitle: undefined,
            processTitle: undefined,
            isPreview: true,
          };
        }),
      );
    },

    replaceCommitPreviewTab(workspaceId, tabId, sha, title) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "git.commit") return tab;
          return {
            ...tab,
            props: { workspaceId, sha },
            title,
            defaultTitle: title,
            customTitle: undefined,
            processTitle: undefined,
            isPreview: true,
          };
        }),
      );
    },

    setViewMode(workspaceId, tabId, mode) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) =>
          tab.type !== "editor" || tab.viewMode === mode ? tab : { ...tab, viewMode: mode },
        ),
      );
    },

    replaceUntitledWithEditor(workspaceId, tabId, props, title) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          if (tab.type !== "untitled") return tab;
          return {
            id: tab.id,
            title,
            defaultTitle: title,
            isPreview: tab.isPreview,
            isPinned: tab.isPinned,
            type: "editor",
            props,
          };
        }),
      );
    },

    ...chatTabSetters(set),

    setBrowserLastUrl(workspaceId, tabId, lastUrl) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) =>
          tab.type === "browser" && tab.props.lastUrl !== lastUrl
            ? { ...tab, props: { ...tab.props, lastUrl } }
            : tab,
        ),
      );
    },

    togglePin(workspaceId, tabId) {
      set((state) =>
        withTab(state, workspaceId, tabId, (tab) => {
          const isPinned = !tab.isPinned;
          return { ...tab, isPinned, isPreview: isPinned ? false : tab.isPreview };
        }),
      );
    },

    killTerminalSessions(workspaceId, tabIds) {
      const wsRecord = get().byWorkspace[workspaceId] ?? {};
      for (const tabId of tabIds) {
        if (wsRecord[tabId]?.type === "terminal") killSession(workspaceId, tabId);
      }
    },

    closeAllForWorkspace(workspaceId) {
      const wsRecord = get().byWorkspace[workspaceId];
      if (!wsRecord) return;

      get().killTerminalSessions(workspaceId, Object.keys(wsRecord));

      set((state) => {
        if (!(workspaceId in state.byWorkspace)) return state;
        const next = { ...state.byWorkspace };
        delete next[workspaceId];
        return { byWorkspace: next };
      });
      useTerminalDeathStore.getState().clearWorkspace(workspaceId);
    },
  };
});

interface UntitledCounterState {
  nextByWorkspace: Record<string, number>;
  claimNext: (workspaceId: string) => number;
  skipPast: (workspaceId: string, index: number) => void;
  clearWorkspace: (workspaceId: string) => void;
}

export const useUntitledCounterStore = create<UntitledCounterState>((set, get) => {
  registerWorkspaceCleanup((id) => {
    get().clearWorkspace(id);
  });

  return {
    nextByWorkspace: {},

    claimNext(workspaceId) {
      const current = get().nextByWorkspace[workspaceId] ?? 1;
      set((state) => ({
        nextByWorkspace: {
          ...state.nextByWorkspace,
          [workspaceId]: current + 1,
        },
      }));
      return current;
    },

    skipPast(workspaceId, index) {
      const next = Math.max(get().nextByWorkspace[workspaceId] ?? 1, index + 1);
      set((state) => ({ nextByWorkspace: { ...state.nextByWorkspace, [workspaceId]: next } }));
    },

    clearWorkspace(workspaceId) {
      set((state) => {
        const next = { ...state.nextByWorkspace };
        delete next[workspaceId];
        return { nextByWorkspace: next };
      });
    },
  };
});
