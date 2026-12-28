import type { TerminalCaret } from "../../../packages/remote-protocol/src/rpc";
import type { RelaySender, TerminalOpener } from "../chat/relay";
import type {
  CliAgentGrouping,
  CliAgentView,
  CliBrowserAction,
  CliEditorView,
  CliFilesMode,
  CliInputMode,
  CliLayoutNode,
  CliPanel,
  CliPanels,
  CliPlacement,
  CliProblem,
  CliShellChange,
  CliShellInfo,
  CliShellPlan,
  CliSplitSide,
  CliTabInfo,
  CliTaskStart,
  CliView,
} from "./ui";

export interface CliUiViewOps {
  "tabs.list": {
    args: { workspaceId: string; agentOrder?: true; includeSession?: true };
    result: { tabs: CliTabInfo[] };
  };
  "terminal.read": {
    args: { workspaceId: string; tabId: string; lines: number; ansi?: boolean };
    result: { text: string; caret?: TerminalCaret };
  };
  "terminal.watch": {
    args: {
      workspaceId: string;
      tabId: string;
      watchId: string;
      lines: number;
      ansi?: boolean;
      scrolls?: boolean;
    };
    result: { text: string; caret?: TerminalCaret };
  };
  "terminal.older": {
    args: { watchId: string; before?: number };
    result: { text: string; before?: number };
  };
  "terminal.unwatch": {
    args: { watchId: string };
    result: Record<string, never>;
  };
  "terminal.resize": {
    args: { workspaceId: string; tabId: string; cols: number; rows: number };
    result: { applied: boolean };
  };
  "editor.open": {
    args: {
      workspaceId: string;
      filePath: string;
      line?: number;
      column?: number;
      view?: CliEditorView;
      placement: CliPlacement;
    };
    result: { tabId: string };
  };
  "commit.open": {
    args: { workspaceId: string; rev: string; placement: CliPlacement };
    result: { tabId: string; sha: string; subject: string };
  };
  "tab.save": {
    args: { workspaceId: string; tabId: string };
    result: { filePath: string; saved: boolean };
  };
  "tab.revert": {
    args: { workspaceId: string; tabId: string };
    result: { filePath: string; reverted: boolean };
  };
  "diff.open": {
    args: {
      workspaceId: string;
      relPath: string;
      leftRef: string;
      rightRef: string;
      placement: CliPlacement;
    };
    result: { tabId: string };
  };
  "terminal.open": {
    args: {
      workspaceId: string;
      cwd: string;
      title?: string;
      command?: string;
      shell?: string;
      profile?: string;
      openedBy?: TerminalOpener;
      placement: CliPlacement;
    };
    result: { tabId: string };
  };
  "terminal.reopen": {
    args: { workspaceId: string; tabId: string };
    result: Record<string, never>;
  };
  "terminal.shells": {
    args: Record<string, never>;
    result: { shells: CliShellInfo[] };
  };
  "terminal.shells.change": {
    args: { change: CliShellChange; approved?: true; before?: string };
    result: CliShellPlan;
  };
  "terminal.input": {
    args: { workspaceId: string; tabId: string; text: string; mode: CliInputMode; enter: boolean };
    result: Record<string, never>;
  };
  "tab.show": {
    args: { workspaceId: string; tabId: string; caller?: { workspaceId: string; tabId: string } };
    result: Record<string, never>;
  };
  "tab.close": {
    args: { workspaceId: string; tabId: string; force: boolean };
    result: Record<string, never>;
  };
  "tab.sandboxSession": {
    args: { workspaceId: string; tabId: string; chatOnly?: true };
    result: string | null;
  };
  "browser.open": {
    args: { workspaceId: string; url: string; placement: CliPlacement };
    result: { tabId: string; url: string };
  };
  "browser.showHeadless": {
    args: { workspaceId: string; tabId: string; url: string; placement: CliPlacement };
    result: Record<string, never>;
  };
  "browser.record.start": {
    args: {
      workspaceId: string;
      tabId: string;
      recordingId: string;
      audio: boolean;
      maxSeconds: number;
    };
    result: Record<string, never>;
  };
  "browser.record.stop": {
    args: { workspaceId: string; recordingId: string };
    result: Record<string, never>;
  };
  "browser.navigate": {
    args: { workspaceId: string; tabId: string; action: CliBrowserAction; url?: string };
    result: { url?: string };
  };
  "browser.permissions": {
    args: { workspaceId: string };
    result: {
      global: Record<string, boolean>;
      sites: { origin: string; permission: string; decision: "allow" | "block" }[];
    };
  };
  "browser.devtools": {
    args: { workspaceId: string; tabId: string };
    result: Record<string, never>;
  };
  "layout.get": {
    args: { workspaceId: string };
    result: { root: CliLayoutNode; activeGroupId: string };
  };
  "layout.focus": {
    args: { workspaceId: string; groupId: string };
    result: Record<string, never>;
  };
  "layout.split": {
    args: { workspaceId: string; tabId: string; groupId: string; side: CliSplitSide };
    result: { groupId: string };
  };
  "layout.ratios": {
    args: { workspaceId: string; ratios: { splitId: string; ratio: number }[] };
    result: Record<string, never>;
  };
  "tab.move": {
    args: { workspaceId: string; tabId: string; groupId: string; index?: number };
    result: Record<string, never>;
  };
  "group.close": {
    args: { workspaceId: string; groupId: string; force: boolean };
    result: { closed: number };
  };
  "tab.rename": {
    args: { workspaceId: string; tabId: string; title: string };
    result: { title: string };
  };
  "tab.pin": {
    args: { workspaceId: string; tabId: string; pinned: boolean };
    result: Record<string, never>;
  };
  "panels.get": {
    args: { workspaceId: string };
    result: CliPanels;
  };
  "panels.set": {
    args: {
      workspaceId: string;
      panel: CliPanel;
      visible?: boolean;
      width?: number;
      mode?: CliFilesMode;
    };
    result: CliPanels;
  };
  "files.reveal": {
    args: { workspaceId: string; filePath: string };
    result: Record<string, never>;
  };
  "problems.list": {
    args: { workspaceId: string };
    result: { problems: CliProblem[] };
  };
  "agentView.get": {
    args: Record<string, never>;
    result: CliAgentView;
  };
  "agentView.show": {
    args: { view: CliView };
    result: Record<string, never>;
  };
  "agentView.place": {
    args: ({ workspaceId: string; tabId: string } | { key: string }) & {
      panelId?: string;
      side?: CliSplitSide;
      index?: number;
      show: boolean;
    };
    result: { panelId: string };
  };
  "agentView.openFile": {
    args: { workspaceId: string; filePath: string; panelId?: string };
    result: { key: string; tabId: string; panelId: string };
  };
  "agentView.remove": {
    args: { workspaceId: string; tabId: string } | { key: string };
    result: Record<string, never>;
  };
  "agentView.close": {
    args: { panelId: string };
    result: { removed: number };
  };
  "agentView.ratios": {
    args: { ratios: { splitId: string; ratio: number }[] };
    result: Record<string, never>;
  };
  "agentView.focus": {
    args: { panelId: string };
    result: Record<string, never>;
  };
  "agentView.group": {
    args: { grouping: CliAgentGrouping };
    result: Record<string, never>;
  };
  "agentView.reorderSessions": {
    args: { workspaceId: string; tabIds: string[] };
    result: { found: boolean };
  };
  "workspace.folders": {
    args: { workspaceId: string };
    result: { folders: string[] };
  };
  "workspace.show": {
    args: { workspaceId: string };
    result: Record<string, never>;
  };
  "task.create": {
    args: {
      parentId: string;
      name: string;
      prompt: string;
      start?: CliTaskStart;
      show: boolean;
      allowTerminal?: boolean;
      openedBy?: TerminalOpener;
      createdBy?: { workspaceId: string; tabId: string };
      from?: RelaySender;
    };
    result: { workspaceId: string; tabId?: string; start: CliTaskStart };
  };
}
