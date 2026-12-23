import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as agentTab from "../../../../../src/renderer/services/chat/agent-tab";
import { ChatController } from "../../../../../src/renderer/services/chat/claude/controller";
import { CodexController } from "../../../../../src/renderer/services/chat/codex/controller";
import { emptyTabState, useChatStore } from "../../../../../src/renderer/services/chat/store";
import { chatHandlers } from "../../../../../src/renderer/services/cli/chat-actions";
import * as typedCommand from "../../../../../src/renderer/services/cli/chat-typed-command";
import * as history from "../../../../../src/renderer/services/remote/history";
import { useAgentProfilesStore } from "../../../../../src/renderer/state/stores/agent-profiles";
import { useLayoutStore } from "../../../../../src/renderer/state/stores/layout/store";
import { useTabsStore } from "../../../../../src/renderer/state/stores/tabs";
import { useWorkspacesStore } from "../../../../../src/renderer/state/stores/workspaces";
import { defaultProfileId } from "../../../../../src/shared/agent-profiles/profiles";
import type { TerminalOpener } from "../../../../../src/shared/chat/relay";
import { WorkspaceMetaSchema } from "../../../../../src/shared/types/workspace";

const workspace = WorkspaceMetaSchema.parse({
  id: "ae4a2867-ac67-4296-af99-e693849ac20c",
  rootPath: "/workspace",
  pinned: false,
  tabs: [],
  name: "Workspace",
});

const args = {
  workspaceId: workspace.id,
  agent: "claude" as const,
  cwd: workspace.rootPath,
  placement: { background: true },
};
const opener: TerminalOpener = { kind: "tab", agent: "codex", name: "Plan", tabId: "plan" };

function propsOf(tabId: string) {
  return useTabsStore.getState().byWorkspace[workspace.id]?.[tabId]?.props;
}

function titleOf(tabId: string) {
  return useTabsStore.getState().byWorkspace[workspace.id]?.[tabId]?.title;
}

const ipcStub = { call: () => Promise.resolve(null), listen: () => {}, off: () => {} };

let restore: () => void;
beforeEach(() => {
  const hadWindow = "window" in globalThis;
  const previousWindow = globalThis.window;
  if (!previousWindow?.ipc) {
    globalThis.window = { ...previousWindow, ipc: ipcStub } as unknown as Window &
      typeof globalThis;
  }
  const { workspaces } = useWorkspacesStore.getState();
  const profiles = useAgentProfilesStore.getState().config;
  const tabs = useTabsStore.getState().byWorkspace;
  const layout = useLayoutStore.getState().byWorkspace;
  useWorkspacesStore.setState({ workspaces: [workspace] });
  restore = () => {
    useTabsStore.setState({ byWorkspace: tabs });
    useLayoutStore.setState({ byWorkspace: layout });
    useWorkspacesStore.setState({ workspaces });
    useAgentProfilesStore.getState().hydrate(profiles);
    if (hadWindow) globalThis.window = previousWindow;
    else Reflect.deleteProperty(globalThis, "window");
  };
});
afterEach(() => restore());

test.each([
  "claude",
  "codex",
] as const)("a %s fork records its caller instead of the source tab's opener", async (agent) => {
  const open = chatHandlers["chat.open"];
  const { tabId } = await open({ ...args, agent, prompt: "", openedBy: opener });
  expect(propsOf(tabId)).toHaveProperty("openedBy", opener);
  const ref = { workspaceId: args.workspaceId, tabId };
  const source = agentTab.agentTabController(ref.workspaceId, tabId);
  if (!source) throw new Error("no source tab");
  const opened =
    source.agent === "claude"
      ? spyOn(ChatController.prototype, "openToRead").mockResolvedValue(undefined)
      : spyOn(CodexController.prototype, "open").mockResolvedValue(undefined);
  const point =
    source.agent === "claude"
      ? spyOn(source.controller, "forkPoint").mockReturnValue({ sessionId: "original" })
      : spyOn(source.controller, "forkPoint").mockReturnValue({ threadId: "original" });
  const prepare = spyOn(CodexController.prototype, "prepareSend").mockResolvedValue(undefined);
  const childIds: string[] = [];
  try {
    const fork = chatHandlers["chat.fork"];
    const caller = { kind: "terminal" as const, agent: "claude" as const, tabId: "caller" };
    useTabsStore.getState().renameTab(ref.workspaceId, tabId, "Plan the trip");
    const child = await fork({ ...ref, openedBy: caller });
    if (agent === "codex") {
      expect(propsOf(child.tabId)).toHaveProperty("fork.title", "Plan the trip");
    }
    childIds.push(child.tabId);
    expect(propsOf(child.tabId)).toHaveProperty("openedBy", caller);
    const user = await fork(ref);
    childIds.push(user.tabId);
    expect(propsOf(user.tabId)).not.toHaveProperty("openedBy");
  } finally {
    opened.mockRestore();
    point.mockRestore();
    prepare.mockRestore();
    for (const id of [tabId, ...childIds]) {
      agentTab.agentTabController(ref.workspaceId, id)?.controller.dispose();
    }
  }
});

test.each([
  "claude",
  "codex",
] as const)("resuming %s records who opened a new tab and keeps the opener of an existing tab", async (agent) => {
  const sessions = spyOn(
    history,
    agent === "claude" ? "claudeSessions" : "codexThreads",
  ).mockResolvedValue(
    ["past", "another"].map((sessionId) => ({
      sessionId,
      title: sessionId,
      lastModified: 1,
      profileId: defaultProfileId(agent),
    })),
  );
  try {
    const resume = chatHandlers["chat.resume"];
    const ref = { workspaceId: args.workspaceId, agent };
    const child = await resume({ ...ref, sessionId: "past", openedBy: opener });
    expect(propsOf(child.tabId)).toHaveProperty("openedBy", opener);
    expect(titleOf(child.tabId)).toBe("past");
    const user = await resume({ ...ref, sessionId: "another" });
    expect(propsOf(user.tabId)).not.toHaveProperty("openedBy");
    expect(await resume({ ...ref, sessionId: "another", openedBy: opener })).toEqual(user);
    expect(propsOf(user.tabId)).not.toHaveProperty("openedBy");
  } finally {
    sessions.mockRestore();
  }
});

test.each([
  "claude",
  "codex",
] as const)("the %s history leaves out conversations another agent opened only when asked", async (agent) => {
  const sessions = spyOn(
    history,
    agent === "claude" ? "claudeSessions" : "codexThreads",
  ).mockResolvedValue([
    { sessionId: "mine", title: "mine", lastModified: 2, profileId: defaultProfileId(agent) },
    {
      sessionId: "child",
      title: "child",
      lastModified: 1,
      profileId: defaultProfileId(agent),
      openedByAgent: true,
    },
  ]);
  try {
    const list = chatHandlers["chat.history"];
    const ref = { workspaceId: args.workspaceId, agent };
    const ids = async (hideAgentOpened?: boolean) =>
      (await list({ ...ref, hideAgentOpened })).sessions.map((s) => s.sessionId);
    expect(await ids()).toEqual(["mine", "child"]);
    expect(await ids(true)).toEqual(["mine"]);
  } finally {
    sessions.mockRestore();
  }
});

function mockClaudeForOpen(mode: string) {
  return spyOn(agentTab, "agentTabController").mockImplementation((_workspaceId, tabId) => {
    const controller = new ChatController({ workspaceId: workspace.id, tabId, cwd: args.cwd });
    const state = emptyTabState();
    useChatStore.getState().update(controller.key, () => ({
      ...state,
      phase: "ready",
      model: {
        ...state.model,
        process: "running",
        permissionMode: mode,
        confirmedPermissionMode: mode,
        init: { commands: [], models: [], remoteControl: false },
      },
    }));
    return { agent: "claude", controller };
  });
}

test.each([
  "different",
  "delayed",
] as const)("a new chat checks a %s permission-mode reply before sending", async (reply) => {
  const target = mockClaudeForOpen("acceptEdits");
  const open = spyOn(ChatController.prototype, "open").mockResolvedValue(undefined);
  const setMode = spyOn(ChatController.prototype, "setPermissionMode").mockImplementation(function (
    this: ChatController,
    mode,
  ) {
    if (reply === "different") return Promise.resolve({ mode: "acceptEdits" });
    setTimeout(() => {
      useChatStore.getState().update(this.key, (prev) => ({
        ...prev,
        model: { ...prev.model, permissionMode: mode, confirmedPermissionMode: mode },
      }));
    }, 10);
    return Promise.resolve({});
  });
  const prepare = spyOn(ChatController.prototype, "prepareSend").mockResolvedValue(undefined);
  const modesWhenSent: Array<string | undefined> = [];
  const send = spyOn(ChatController.prototype, "send").mockImplementation(function (
    this: ChatController,
  ) {
    modesWhenSent.push(this.state.model.confirmedPermissionMode);
    return Promise.resolve();
  });
  try {
    const result = await chatHandlers["chat.open"]({
      ...args,
      prompt: "Review this",
      settings: { mode: "plan" },
    });
    expect(setMode).toHaveBeenCalledWith("plan");
    if (reply === "different") {
      expect(result.error).toBeTruthy();
      expect(send).not.toHaveBeenCalled();
    } else {
      expect(result.error).toBeUndefined();
      expect(modesWhenSent).toEqual(["plan"]);
    }
  } finally {
    target.mock.results.forEach((result) => {
      if (result.type === "return") result.value?.controller.dispose();
    });
    target.mockRestore();
    open.mockRestore();
    setMode.mockRestore();
    prepare.mockRestore();
    send.mockRestore();
  }
});

test("an exact profile ID takes precedence over a name and duplicate names require an ID", async () => {
  useAgentProfilesStore.getState().hydrate({
    profiles: [
      { id: "claude-default", name: "claude-8301a924", agent: "claude", color: "blue", dir: "" },
      { id: "claude-8301a924", name: "Office", agent: "claude", color: "cyan", dir: "/office" },
      { id: "claude-1de212b3", name: "office", agent: "claude", color: "violet", dir: "/other" },
    ],
    rules: [],
    defaults: {},
  });
  const target = spyOn(agentTab, "agentTabController").mockReturnValue(null);
  try {
    const open = chatHandlers["chat.open"];
    await expect(open({ ...args, prompt: "", profile: "Office" })).rejects.toThrow(
      /profile ID|프로필 ID|ambiguousProfile/,
    );
    const { tabId } = await open({ ...args, prompt: "", profile: "claude-8301a924" });
    expect(useTabsStore.getState().byWorkspace[workspace.id]?.[tabId]?.props).toMatchObject({
      profileId: "claude-8301a924",
    });
  } finally {
    target.mockRestore();
  }
});

test("a new chat with a prompt and no settings returns its tab ID and startup failure", async () => {
  const target = mockClaudeForOpen("default");
  const open = spyOn(ChatController.prototype, "open").mockRejectedValue(
    new Error("Claude startup failed"),
  );
  const send = spyOn(ChatController.prototype, "send").mockResolvedValue(undefined);
  try {
    const result = await chatHandlers["chat.open"]({ ...args, prompt: "Review this" });
    expect(result).toEqual({ tabId: expect.any(String), error: "Claude startup failed" });
    expect(open).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  } finally {
    target.mock.results.forEach((result) => {
      if (result.type === "return") result.value?.controller.dispose();
    });
    target.mockRestore();
    open.mockRestore();
    send.mockRestore();
  }
});

test("a tab opened with a command takes its title from it", async () => {
  const opened = spyOn(CodexController.prototype, "open").mockResolvedValue(undefined);
  const ran = spyOn(typedCommand, "runTypedCommand").mockResolvedValue({ name: "goal" });
  const { tabId } = await chatHandlers["chat.open"]({
    ...args,
    agent: "codex",
    prompt: "/goal All tests pass",
    openedBy: opener,
  });
  try {
    expect(ran).toHaveBeenCalledTimes(1);
    const tab = useTabsStore.getState().byWorkspace[workspace.id]?.[tabId];
    expect(tab?.title).toBe("/goal All tests pass");
  } finally {
    opened.mockRestore();
    ran.mockRestore();
    agentTab.agentTabController(workspace.id, tabId)?.controller.dispose();
  }
});
