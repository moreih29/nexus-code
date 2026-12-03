import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test";

const STATUS = {
  merge: [],
  staged: [],
  working: [{ relPath: "a.txt", xy: ".M", conflictType: null }],
  untracked: [],
  branch: { current: "main", upstream: null, ahead: 0, behind: 0, isUnborn: false },
  capabilities: { hasHEAD: true, remotes: [], stashCount: 0, tagCount: 0 },
  operationState: { kind: "none" },
  lastFetchedAt: null,
};

const ipcCallResult = mock((_channel: string, method: string) =>
  Promise.resolve({ ok: true as const, value: method === "getStatus" ? STATUS : {} }),
);

mock.module("../../../../../src/renderer/ipc/client", () => ({
  ipcCallResult,
  ipcListen: mock(() => () => {}),
  ipcStream: mock(() => ({ promise: Promise.resolve(undefined), onProgress: mock(() => {}) })),
  canUseIpcBridge: mock(() => false),
  unwrapGitResult: (result: { ok: boolean; value?: unknown }) => result.value,
}));

mock.module("../../../../../src/renderer/state/workspace-cleanup", () => ({
  registerWorkspaceCleanup: mock(() => () => {}),
}));

import { useGitStore } from "../../../../../src/renderer/state/stores/git";
import {
  applyFsChangedEvent,
  applyRepoInfoEvent,
} from "../../../../../src/renderer/state/stores/git/event-subscriptions";
import { createDefaultSession } from "../../../../../src/renderer/state/stores/git/session-defaults";
import { GIT_STATUS_HINT_DEBOUNCE_MS } from "../../../../../src/shared/util/timing-constants";

const WS = "00000000-0000-0000-0000-0000000000bb";
const REPO = { kind: "repo" as const, gitDir: "/repo/.git", topLevel: "/repo" };

function seed(overrides: Parameters<typeof createDefaultSession>[0]): void {
  useGitStore.setState((state) => {
    const next = new Map(state.sessions);
    next.set(WS, createDefaultSession(overrides));
    return { sessions: next };
  });
}

const session = () => useGitStore.getState().sessions.get(WS);

async function settle(): Promise<void> {
  jest.advanceTimersByTime(GIT_STATUS_HINT_DEBOUNCE_MS + 50);
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("applyRepoInfoEvent", () => {
  it("reads the status again when a late detecting → repo pair cleared it", async () => {
    seed({ repoInfo: REPO, status: STATUS as never, branchInfo: STATUS.branch });

    applyRepoInfoEvent(WS, { kind: "detecting" });
    expect(session()?.status).toBeNull();
    applyRepoInfoEvent(WS, REPO);
    await settle();

    expect(session()?.status?.branch?.current).toBe("main");
    expect(session()?.branchInfo?.current).toBe("main");
  });

  it("keeps a Windows topLevel with forward slashes", () => {
    seed({ repoInfo: REPO, status: STATUS as never, branchInfo: STATUS.branch });

    applyRepoInfoEvent(WS, {
      kind: "repo",
      gitDir: "C:\\work\\demo\\.git",
      topLevel: "C:\\work\\demo",
    });

    expect(session()?.repoInfo).toEqual({
      kind: "repo",
      gitDir: "C:\\work\\demo\\.git",
      topLevel: "C:/work/demo",
    });
  });

  it("leaves the status to a fetch already in flight", async () => {
    seed({ statusFetching: true });
    ipcCallResult.mockClear();

    applyRepoInfoEvent(WS, REPO);
    await settle();

    expect(ipcCallResult.mock.calls.some(([, method]) => method === "getStatus")).toBe(false);
  });
});

describe("applyFsChangedEvent", () => {
  const detections = () =>
    ipcCallResult.mock.calls.filter(([, method]) => method === "refreshDetection").length;

  it.each([
    [[".git"], 1],
    [[".git/HEAD", ".git/config"], 1],
    [["src/a.ts"], 0],
    [[".github/workflows/ci.yml"], 0],
  ])("a workspace that is not a repository detects again after %p changes", async (paths, times) => {
    seed({ repoInfo: { kind: "non-repo" } });
    ipcCallResult.mockClear();

    applyFsChangedEvent(
      WS,
      paths.map((relPath) => ({ relPath })),
    );
    applyFsChangedEvent(WS, [{ relPath: ".git/index" }].slice(0, times));
    await settle();

    expect(detections()).toBe(times);
  });

  it("does not detect again for a repository that already is one", async () => {
    seed({ repoInfo: REPO, status: STATUS as never, branchInfo: STATUS.branch });
    ipcCallResult.mockClear();

    applyFsChangedEvent(WS, [{ relPath: ".git/HEAD" }]);
    await settle();

    expect(detections()).toBe(0);
  });
});
