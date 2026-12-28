import { askCliConsent, settleCliConsent } from "@/components/cli/consent-dialog";
import { EMPTY_TREE } from "@/components/editor/diff-refs";
import { ipcCallResult } from "@/ipc/client";
import { openNewUntitledTab } from "@/state/operations/tabs";
import { useActiveStore } from "@/state/stores/active";
import { useAgentProfilesStore } from "@/state/stores/agent-profiles";
import { isAgentViewShown, useAgentViewStore } from "@/state/stores/agent-view";
import { useClaudeStatusStore } from "@/state/stores/claude-status";
import { useGitStore } from "@/state/stores/git";
import { useLayoutStore } from "@/state/stores/layout/store";
import { useMountedWorkspacesStore } from "@/state/stores/mounted-workspaces";
import { useTabsStore } from "@/state/stores/tabs";
import { resolvedTaskAgent } from "@/state/stores/terminal";
import { tasksOf, useWorkspacesStore } from "@/state/stores/workspaces";
import { hasProfile, PROFILE_AGENTS } from "../../../shared/agent-profiles/profiles";
import type { CliUiOp } from "../../../shared/cli/ui";
import { sameShellChoice } from "../../../shared/pty/shell";
import { shortId } from "../../../shared/util/short-id";
import { activateWorkspace } from "../../state/operations/workspace-selection";
import { holdsInAgentView, showBesideCaller } from "../agent-view/show";
import { existingChatController } from "../chat/claude/controller";
import { FAILURE } from "../chat/failure-text";
import { isPreviewable } from "../editor/preview/previewable";
import { closeTabWithConfirm } from "../editor/save/close-tab";
import { countUnsavedBuffers } from "../editor/save/unsaved-guard";
import { requestEditorReveal } from "../editor/tabs/pending-reveal";
import { finishRecordingIn } from "../notes/recorder-interruptions";
import { runningProgram } from "../terminal/close-confirm";
import { loadShellMenu, type ShellEntry, shellNamed } from "../terminal/installed-shells";
import { closeTerminal } from "../terminal/open-terminal";
import { queueStartupInput } from "../terminal/pty-client";
import { getTerminalController, whenTerminalController } from "../terminal/terminal-registry";
import type { TerminalController } from "../terminal/types";
import { removeTaskKeeping, startTask, taskStartOf } from "../workspace/tasks";
import { callOrFail, tabRecord } from "./action-helpers";
import { browserActionHandlers } from "./actions-browser";
import { fileActionHandlers, hasUnsavedChanges } from "./actions-file";
import { type CliUiHandler, UiRequestError } from "./handler";
import type { LayoutOp } from "./layout-actions";
import { findTabs, groupOf, openTab, showOpenTab } from "./placement";

export { tabRecord } from "./action-helpers";
export { hasUnsavedChanges } from "./actions-file";
export { type CliUiHandler, UiRequestError } from "./handler";

function hasAnyProfile(id: string): boolean {
  const config = useAgentProfilesStore.getState().config;
  return PROFILE_AGENTS.some((agent) => hasProfile(config, agent, id));
}

const ENTER_DELAY_MS = 120;

const TERMINAL_START_MS = 10_000;

export async function startedTerminal(
  workspaceId: string,
  tabId: string,
): Promise<TerminalController> {
  const until = Date.now() + TERMINAL_START_MS;
  let controller = getTerminalController(tabId);
  if (!controller) {
    if (tabRecord(workspaceId, tabId).type !== "terminal") {
      throw new UiRequestError("that tab is not a terminal");
    }
    useMountedWorkspacesStore.getState().mount(workspaceId);
    controller = await whenTerminalController(tabId, TERMINAL_START_MS);
  }
  if (!controller || !(await controller.whenReady(Math.max(0, until - Date.now())))) {
    throw new UiRequestError("that terminal did not start");
  }
  return controller;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const actionHandlers: {
  [K in Exclude<
    CliUiOp,
    | "tabs.list"
    | "tab.sandboxSession"
    | "terminal.read"
    | "terminal.watch"
    | "terminal.older"
    | "terminal.unwatch"
    | "terminal.resize"
    | "events.read"
    | "sessions.results"
    | "sessions.snapshot"
    | "sessions.markSeen"
    | "settings.instructions"
    | "settings.instructions.set"
    | "settings.keys"
    | "settings.keys.set"
    | "settings.lspStatus"
    | "settings.updateStatus"
    | "settings.updateCheck"
    | "settings.logsPath"
    | "settings.list"
    | "settings.set"
    | "settings.open"
    | "terminal.shells.change"
    | LayoutOp
    | `chat.${string}`
    | `note.${string}`
    | `agentView.${string}`
  >]: CliUiHandler<K>;
} = {
  "editor.open": async ({ workspaceId, filePath, line, column, view, placement }) => {
    const previewable = isPreviewable(filePath) === "supported";
    if (view === "preview" && !previewable) {
      throw new UiRequestError(`${filePath.split(/[\\/]/).pop()} has no preview`);
    }
    const open = findTabs(
      workspaceId,
      (tab) => tab.type === "editor" && tab.props.filePath === filePath,
    );
    const tabId =
      showOpenTab(workspaceId, open, placement) ??
      openTab(workspaceId, { type: "editor", props: { workspaceId, filePath } }, placement);
    if (view !== undefined && previewable) {
      useTabsStore
        .getState()
        .setViewMode(workspaceId, tabId, view === "source" ? "raw" : "preview");
    }
    if (line !== undefined) {
      const at = { lineNumber: line, column: column ?? 1 };
      requestEditorReveal({
        workspaceId,
        filePath,
        tabId,
        range: {
          startLineNumber: at.lineNumber,
          startColumn: at.column,
          endLineNumber: at.lineNumber,
          endColumn: at.column,
        },
        preserveFocus: true,
      });
    }
    return { tabId };
  },

  "diff.open": async ({ workspaceId, relPath, leftRef, rightRef, placement }) => {
    const unborn =
      useGitStore.getState().sessions.get(workspaceId)?.status?.branch?.isUnborn ?? false;
    const left = unborn && leftRef === "HEAD" ? EMPTY_TREE : leftRef;
    const open = findTabs(
      workspaceId,
      (tab) =>
        tab.type === "editor.diff" &&
        tab.props.relPath === relPath &&
        tab.props.leftRef === left &&
        tab.props.rightRef === rightRef &&
        tab.props.oldRelPath === undefined,
    );
    const props = { workspaceId, relPath, leftRef: left, rightRef };
    const tabId =
      showOpenTab(workspaceId, open, placement) ??
      openTab(workspaceId, { type: "editor.diff", props }, placement);
    return { tabId };
  },

  "commit.open": async ({ workspaceId, rev, placement }) => {
    const found = await ipcCallResult("git", "commitDetail", {
      workspaceId,
      sha: `${rev}^{commit}`,
    });
    if (!found.ok) {
      throw new UiRequestError(
        /unknown revision|bad revision|ambiguous argument|not a valid|bad object/i.test(
          found.message ?? "",
        )
          ? `no commit is named "${rev}"`
          : (found.message ?? "the commit could not be read"),
      );
    }
    const { sha, subject } = found.value;
    const open = findTabs(workspaceId, (tab) => tab.type === "git.commit" && tab.props.sha === sha);
    const tabId =
      showOpenTab(workspaceId, open, placement) ??
      openTab(workspaceId, { type: "git.commit", props: { workspaceId, sha } }, placement);
    return { tabId, sha, subject };
  },

  "terminal.reopen": async ({ workspaceId, tabId }) => {
    const tab = tabRecord(workspaceId, tabId);
    if (tab.type !== "terminal" || !tab.props.dead)
      throw new UiRequestError("that terminal has not exited");
    const controller = await startedTerminal(workspaceId, tabId);
    await controller.reopen();
    useTabsStore.getState().setTerminalDead(workspaceId, tabId, false);
    return {};
  },

  "terminal.open": async ({
    workspaceId,
    cwd,
    title,
    command,
    shell,
    profile,
    openedBy,
    placement,
  }) => {
    const choice = shell === undefined ? undefined : (await shellByName(shell)).choice;
    if (profile !== undefined && !hasAnyProfile(profile)) {
      throw new UiRequestError(`no profile "${profile}"`);
    }
    const props = {
      cwd,
      ...(choice ? { shell: choice } : {}),
      ...(profile !== undefined ? { profile } : {}),
      ...(openedBy ? { openedBy } : {}),
    };
    const tabId = openTab(workspaceId, { type: "terminal", props }, placement);
    if (title) useTabsStore.getState().renameTab(workspaceId, tabId, title);
    if (command) queueStartupInput(workspaceId, tabId, () => `${command}\r`);
    useMountedWorkspacesStore.getState().mount(workspaceId);
    return { tabId };
  },

  "terminal.shells": async () => {
    const { entries, defaultShell } = await loadShellMenu();
    return {
      shells: entries.map((entry) => ({
        name: entry.name,
        kind: entry.choice.kind,
        id: entry.choice.id,
        path: entry.path,
        isDefault: sameShellChoice(entry.choice, defaultShell),
      })),
    };
  },

  "terminal.input": async ({ workspaceId, tabId, text, mode, enter }) => {
    const controller = await startedTerminal(workspaceId, tabId);
    if (text !== "" && !controller.input(text, mode)) {
      throw new UiRequestError("that terminal has not opened yet");
    }
    if (enter) {
      if (text !== "") await sleep(ENTER_DELAY_MS);
      controller.input("\r", "keys");
    }
    return {};
  },

  "tab.show": async ({ workspaceId, tabId, caller }) => {
    const groupId = groupOf(workspaceId, tabId);
    if (!groupId) throw new UiRequestError(FAILURE.tabGone);
    if (isAgentViewShown() && holdsInAgentView(tabRecord(workspaceId, tabId).type)) {
      showBesideCaller(workspaceId, tabId, caller ?? null);
      return {};
    }
    useLayoutStore.getState().setActiveTabInGroup({ workspaceId, groupId, tabId });
    if (useActiveStore.getState().activeWorkspaceId !== workspaceId) {
      activateWorkspace(workspaceId);
    } else {
      useAgentViewStore.getState().setMode("workspace");
    }
    return {};
  },

  "tab.close": async ({ workspaceId, tabId, force }) => {
    const tab = tabRecord(workspaceId, tabId);
    if (tab.type === "terminal") {
      if (!force && !tab.props.dead) {
        const program = await runningProgram(workspaceId, tabId);
        if (program !== null) {
          throw new UiRequestError(`${program} is running there; add --force to close it anyway`);
        }
      }
      closeTerminal(tabId);
      return {};
    }
    if (hasUnsavedChanges(workspaceId, tab)) {
      throw new UiRequestError("it has unsaved changes; save or close it in the app");
    }
    await closeTabWithConfirm(workspaceId, tabId, { askIfRunning: false });
    return {};
  },

  ...browserActionHandlers,
  ...fileActionHandlers,

  "workspace.folders": async ({ workspaceId }) => {
    const folders = new Set<string>();
    for (const tab of Object.values(useTabsStore.getState().byWorkspace[workspaceId] ?? {})) {
      if (tab.type !== "claude") continue;
      for (const dir of existingChatController(workspaceId, tab.id)?.addedDirectories() ?? []) {
        folders.add(dir);
      }
    }
    return { folders: [...folders] };
  },

  "workspace.dismissNotifications": async ({ workspaceId }) => {
    await callOrFail(ipcCallResult("claude", "clearWorkspace", { workspaceId }));
    useClaudeStatusStore.getState().clearWorkspace(workspaceId);
    return {};
  },

  "editor.newUntitled": async ({ workspaceId }) => ({
    tabId: openNewUntitledTab(workspaceId).id,
  }),

  "workspace.show": async ({ workspaceId }) => {
    activateWorkspace(workspaceId);
    return {};
  },

  "task.create": async ({
    parentId,
    name,
    prompt,
    start,
    show,
    createdBy,
    from,
    allowTerminal,
    openedBy,
  }) => {
    const how = start ?? taskStartOf(resolvedTaskAgent());
    if (allowTerminal === false && "command" in how && how.command)
      throw new UiRequestError("a worktree command requires terminal control");
    const started = await startTask(parentId, name, prompt, how, createdBy, from, openedBy);
    if (!("task" in started)) throw new UiRequestError(started.message);
    if (started.tabId === null) {
      if (show) activateWorkspace(started.task.id);
      return { workspaceId: started.task.id, start: started.start };
    }
    const tab = useTabsStore.getState().byWorkspace[started.task.id]?.[started.tabId];
    if (show && createdBy && isAgentViewShown() && tab && holdsInAgentView(tab.type)) {
      showBesideCaller(started.task.id, started.tabId, createdBy);
    } else if (show) activateWorkspace(started.task.id);
    else useMountedWorkspacesStore.getState().mount(started.task.id);
    return { workspaceId: started.task.id, tabId: started.tabId, start: started.start };
  },

  "task.remove": async ({ taskId, force, deleteBranch }) => {
    const unsaved = countUnsavedBuffers(taskId);
    if (unsaved > 0) {
      throw new UiRequestError(
        `it has ${unsaved} unsaved file${unsaved === 1 ? "" : "s"}; save or close them in the app`,
      );
    }
    const removed = await removeTaskKeeping(taskId, { force, deleteBranch });
    if ("kind" in removed && removed.kind === "worktree-dirty") {
      throw new UiRequestError(
        "its worktree has uncommitted changes; add --force to throw them away",
      );
    }
    if ("kind" in removed) throw new UiRequestError(removed.message);
    return { keptBranch: removed.keptBranch, deletedBranch: removed.deletedBranch };
  },

  "workspace.remove": async ({ workspaceId }) => {
    const tasks = tasksOf(useWorkspacesStore.getState().workspaces, workspaceId);
    const unsaved = [workspaceId, ...tasks.map((task) => task.id)].reduce(
      (sum, id) => sum + countUnsavedBuffers(id),
      0,
    );
    if (unsaved > 0) {
      throw new UiRequestError(
        `it has ${unsaved} unsaved file${unsaved === 1 ? "" : "s"}; save or close them in the app`,
      );
    }
    await finishRecordingIn(workspaceId);
    await callOrFail(ipcCallResult("workspace", "remove", { id: workspaceId }));
    return {};
  },

  "consent.ask": async (args) => {
    const { id, fromWorkspaceId, fromTabId, toWorkspaceId, change, timeoutMs, fromDevice } = args;
    const workspaces = useWorkspacesStore.getState().workspaces;
    const name = (id: string) => workspaces.find((w) => w.id === id)?.name ?? shortId(id);
    const grantWorkspaceId = workspaces.find((w) => w.id === toWorkspaceId)?.task?.parentId;
    const fromTab = fromDevice
      ? undefined
      : useTabsStore.getState().byWorkspace[fromWorkspaceId]?.[fromTabId];
    const answer = await askCliConsent({
      ...(id ? { id } : {}),
      fromWorkspace: fromDevice ? "" : name(fromWorkspaceId),
      fromTab: args.fromName ?? fromTab?.title ?? shortId(fromTabId),
      ...(fromTab?.type === "claude" || fromTab?.type === "codex"
        ? { fromAgent: fromTab.type }
        : {}),
      ...(fromDevice ? { fromDevice } : {}),
      toWorkspace: name(toWorkspaceId),
      ...(args.crossWorkspace ? { crossWorkspace: name(grantWorkspaceId ?? toWorkspaceId) } : {}),
      sameWorkspace: !fromDevice && fromWorkspaceId === toWorkspaceId,
      change,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
    return { answer };
  },

  "consent.settle": async ({ id, answer, by }) => ({ settled: settleCliConsent(id, answer, by) }),
};

async function shellByName(name: string): Promise<ShellEntry> {
  const { entries } = await loadShellMenu();
  const entry = shellNamed(entries, name);
  if (entry) return entry;
  const names = entries.map((e) => e.name).join(", ");
  throw new UiRequestError(`no shell is named "${name}"; this machine has ${names}`);
}
