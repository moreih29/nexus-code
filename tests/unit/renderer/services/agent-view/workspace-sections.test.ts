import { describe, expect, test } from "bun:test";
import type { RemoteSession } from "../../../../../packages/remote-protocol/src/rpc";
import { remoteListEntries } from "../../../../../src/renderer/components/agent-view/remote-session-lists";
import type { AgentSession } from "../../../../../src/renderer/services/agent-sessions/model";
import { sessionTree } from "../../../../../src/renderer/services/agent-sessions/session-tree";
import { localListEntries } from "../../../../../src/renderer/services/agent-view/sidebar-tree";
import {
  type ListEntry,
  type SectionsInput,
  workspaceSections,
} from "../../../../../src/renderer/services/agent-view/workspace-sections";
import type { WorkspaceMeta } from "../../../../../src/shared/types/workspace";

interface Row {
  workspaceId: string;
  tabId: string;
  state?: "running" | "idle";
  shell?: true;
  parent?: string;
}

const WORKSPACES = [{ id: "app" }, { id: "task", parentId: "app" }, { id: "other" }];

function localEntries(rows: readonly Row[], order = {}): readonly ListEntry[] {
  const session = ({ workspaceId, tabId, state = "idle", shell, parent }: Row): AgentSession => ({
    key: `${workspaceId}:${tabId}`,
    workspaceId,
    tabId,
    title: tabId,
    kind: shell ? "terminal" : "claude",
    agent: shell ? undefined : "claude",
    state,
    phase: state,
    estimated: false,
    since: undefined,
    message: undefined,
    prompt: undefined,
    ...(parent ? { parent: { kind: "tab", tabId: parent, name: parent } } : {}),
  });
  const worktrees = WORKSPACES.map(({ id }) => {
    const own = rows.filter(({ workspaceId }) => workspaceId === id);
    return {
      workspace: { id } as WorkspaceMeta,
      isRoot: id !== "task",
      branch: undefined,
      sessions: own.filter(({ shell }) => !shell).map(session),
      shells: own.filter(({ shell }) => shell).map(session),
    };
  });
  const families = [{ root: { id: "app" } as WorkspaceMeta, worktrees }];
  return localListEntries(families, sessionTree(worktrees.flatMap((w) => w.sessions)), order);
}

function remoteEntries(rows: readonly Row[]): readonly ListEntry[] {
  const sessions = rows.map(
    ({ workspaceId, tabId, state = "idle", shell, parent }): RemoteSession => ({
      workspaceId,
      tabId,
      kind: shell ? "terminal" : "claude",
      title: tabId,
      state,
      ...(parent ? { openedBy: { workspaceId, tabId: parent, kind: "tab" } } : {}),
    }),
  );
  return remoteListEntries("mac", sessions, "").entries;
}

function sections(entries: readonly ListEntry[], over: Partial<SectionsInput> = {}) {
  return workspaceSections({
    workspaces: WORKSPACES,
    entries,
    query: "",
    canStart: true,
    inPanel: () => false,
    busy: () => false,
    folded: () => false,
    worktreesOpen: () => false,
    terminalsOpen: () => false,
    ...over,
  }).map(({ id, rows, shells, quietWorktrees, hidden, counts }) => ({
    id,
    rows: rows.map(({ session }) => session.title),
    shells: shells.map(({ session }) => session.title),
    quietWorktrees,
    hidden,
    running: counts.running,
  }));
}

const same = (rows: readonly Row[], over?: Partial<SectionsInput>) => {
  const local = sections(localEntries(rows), over);
  expect(sections(remoteEntries(rows), over)).toEqual(local);
  return local;
};

describe("this computer's list and another computer's list", () => {
  const chat = { workspaceId: "app", tabId: "chat" };
  const shell = { workspaceId: "app", tabId: "zsh", shell: true } as const;
  const quiet = { workspaceId: "task", tabId: "quiet" };

  test("put plain terminals and quiet worktrees behind the same chips", () => {
    expect(same([chat, shell, quiet])).toEqual([
      { id: "app", rows: ["chat"], shells: ["zsh"], quietWorktrees: 1, hidden: 0, running: 0 },
      { id: "other", rows: [], shells: [], quietWorktrees: 0, hidden: 0, running: 0 },
    ]);
  });

  test("count a worktree that is unfolded and keep it under its workspace", () => {
    const [app, task] = same([chat, quiet], { worktreesOpen: (id) => id === "app" });
    expect(app?.quietWorktrees).toBe(1);
    expect(task).toMatchObject({ id: "task", rows: ["quiet"] });
  });

  test("always show a worktree at work, and sum it up on its workspace", () => {
    const [app, task] = same([chat, { ...quiet, state: "running" }]);
    expect(app).toMatchObject({ quietWorktrees: 0, running: 1 });
    expect(task?.rows).toEqual(["quiet"]);
  });

  test("hide idle rows, terminals and worktrees in a folded workspace and say how many", () => {
    const [app, next] = same([chat, shell, quiet], {
      folded: (id) => id === "app",
      terminalsOpen: () => true,
    });
    expect(app).toMatchObject({ rows: [], shells: [], quietWorktrees: 0, hidden: 3 });
    expect(next?.id).toBe("other");
  });

  test("keep a folded workspace's running conversation", () => {
    const rows = [chat, { workspaceId: "app", tabId: "busy", state: "running" } as const];
    expect(same(rows, { folded: () => true })[0]).toMatchObject({ rows: ["busy"], hidden: 1 });
  });

  test("open a folded workspace while its rows are being reordered", () => {
    const [app] = same([chat], { folded: () => true, reordering: "app" });
    expect(app).toMatchObject({ rows: ["chat"], hidden: 0 });
  });

  test("find a plain terminal by its name, under the workspace it belongs to", () => {
    const found = sections(localEntries([{ ...shell, workspaceId: "task" }]), { query: "zsh" });
    expect(found.map(({ id, rows }) => [id, rows])).toEqual([
      ["app", []],
      ["task", ["zsh"]],
    ]);
    expect(sections(localEntries([shell]), { query: "vim" })).toEqual([]);
  });
});

test("a terminal open in a panel is listed as a row and keeps its worktree in sight", () => {
  const entries = localEntries([{ workspaceId: "task", tabId: "zsh", shell: true }]);
  const [app, task] = sections(entries, { inPanel: (key) => key === "task:zsh" });
  expect(app?.quietWorktrees).toBe(0);
  expect(task).toMatchObject({ id: "task", rows: ["zsh"], shells: [] });
});

test("a worktree whose conversation runs a sub-agent stays in sight", () => {
  const entries = localEntries([{ workspaceId: "task", tabId: "lead" }]);
  expect(sections(entries, { busy: (key) => key === "task:lead" })[1]?.rows).toEqual(["lead"]);
});

test("a computer that takes no new sessions lists only workspaces with something in them", () => {
  const entries = remoteEntries([{ workspaceId: "other", tabId: "chat" }]);
  expect(sections(entries, { canStart: false }).map(({ id }) => id)).toEqual(["other"]);
});

test("terminals shown as rows come after the conversations in the order the user dragged", () => {
  const rows = [
    { workspaceId: "app", tabId: "a" },
    { workspaceId: "app", tabId: "zsh", shell: true },
    { workspaceId: "app", tabId: "b" },
  ] as const;
  const entries = localEntries(rows, { app: ["app:b", "app:a"] });
  expect(sections(entries, { inPanel: () => true })[0]?.rows).toEqual(["b", "a", "zsh"]);
});
