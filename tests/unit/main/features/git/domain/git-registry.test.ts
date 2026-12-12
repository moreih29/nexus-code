import { describe, expect, it, mock } from "bun:test";
import type { AgentBackedProvider } from "../../../../../../src/main/features/fs/bridge/provider";
import {
  GitRegistry,
  NON_REPO_RECHECK_MS,
} from "../../../../../../src/main/features/git/domain/registry";
import {
  AGENT_REQUEST_FAILED_CODE,
  GIT_RUN_METHOD,
  GIT_STATUS_METHOD,
} from "../../../../../../src/shared/git/protocol";
import { GIT_DETECT_METHOD } from "../../../../../../src/shared/git/protocol-stash";
import {
  DEFAULT_GIT_OPERATION_STATE,
  DEFAULT_REPO_CAPABILITIES,
  type GitStatus,
} from "../../../../../../src/shared/git/types";
import type { WorkspaceMeta } from "../../../../../../src/shared/types/workspace";

const WORKSPACE_ID = "123e4567-e89b-12d3-a456-426614174020";

function makeSshWorkspace(remotePath = "/srv/repo"): WorkspaceMeta {
  return {
    id: WORKSPACE_ID,
    name: "ssh-workspace",
    rootPath: remotePath,
    location: { kind: "ssh", host: "dev.example.com", remotePath },
    color: "auto",
    pinned: false,
    lastOpenedAt: new Date().toISOString(),
    tabs: [],
  };
}

describe("GitRegistry on a folder that becomes a repository later", () => {
  it("looks again after a while and finds the new repository quietly", async () => {
    let clock = 1_000_000;
    const host = laterRepoHost();
    const { registry, broadcast } = makeRegistryFor(
      [[makeSshWorkspace(), host.provider]],
      () => clock,
    );

    expect(await registry.getOrDetect(WORKSPACE_ID)).toBeNull();
    expect(registry.getRepoInfo(WORKSPACE_ID)).toEqual({ kind: "non-repo" });
    host.init();
    clock += NON_REPO_RECHECK_MS - 1;
    expect(await registry.getOrDetect(WORKSPACE_ID)).toBeNull();
    expect(host.detectCalls()).toBe(1);

    broadcast.mockClear();
    clock += 1;
    expect(await registry.getOrDetect(WORKSPACE_ID)).not.toBeNull();
    expect(registry.getRepoInfo(WORKSPACE_ID)).toMatchObject({ kind: "repo" });
    const kinds = broadcast.mock.calls.map(
      ([, , payload]) => (payload as { info: { kind: string } }).info.kind,
    );
    expect(kinds).toEqual(["repo"]);
  });

  it("does not announce a recheck that still finds no repository", async () => {
    let clock = 1_000_000;
    const host = laterRepoHost();
    const { registry, broadcast } = makeRegistryFor(
      [[makeSshWorkspace(), host.provider]],
      () => clock,
    );
    await registry.getOrDetect(WORKSPACE_ID);
    broadcast.mockClear();
    clock += NON_REPO_RECHECK_MS;
    expect(await registry.getOrDetect(WORKSPACE_ID)).toBeNull();
    expect(host.detectCalls()).toBe(2);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("refreshDetection finds it right away", async () => {
    const host = laterRepoHost();
    const { registry } = makeRegistryFor([[makeSshWorkspace(), host.provider]]);
    expect(await registry.getOrDetect(WORKSPACE_ID)).toBeNull();
    host.init();
    expect(await registry.refreshDetection(WORKSPACE_ID)).toMatchObject({ kind: "repo" });
  });
});

describe("GitRegistry on a host without Git", () => {
  const OTHER_ID = "123e4567-e89b-12d3-a456-426614174021";

  it("reports git-missing and stops asking the agent", async () => {
    const host = noGitHost();
    const { registry, broadcast } = makeRegistryFor([[makeSshWorkspace(), host.provider]]);

    expect(await registry.getOrDetect(WORKSPACE_ID)).toBeNull();

    expect(registry.getRepoInfo(WORKSPACE_ID)).toEqual({ kind: "git-missing" });
    expect(broadcast).toHaveBeenCalledWith("git", "repoInfoChanged", {
      workspaceId: WORKSPACE_ID,
      info: { kind: "git-missing" },
    });
    expect(await registry.getOrDetect(WORKSPACE_ID)).toBeNull();
    expect(host.detectCalls()).toBe(1);
  });

  it("keeps a git-missing failure to the workspace whose host has no Git", async () => {
    const other: WorkspaceMeta = { ...makeSshWorkspace("/srv/other"), id: OTHER_ID };
    const { registry } = makeRegistryFor([
      [makeSshWorkspace(), noGitHost({ asError: true }).provider],
      [other, fakeAgentProvider()],
    ]);
    await expect(registry.getOrDetect(WORKSPACE_ID)).rejects.toMatchObject({
      kind: "git-missing",
    });

    expect(registry.getRepoInfo(WORKSPACE_ID)).toEqual({ kind: "git-missing" });
    expect(registry.getRepoInfo(OTHER_ID)).toEqual({ kind: "detecting" });
    expect((await registry.getOrDetect(OTHER_ID))?.topLevel).toBe("/srv/other");
  });

  it("finds the repository on refresh once the host has Git", async () => {
    const host = noGitHost();
    const { registry } = makeRegistryFor([[makeSshWorkspace(), host.provider]]);
    await registry.getOrDetect(WORKSPACE_ID);

    host.installGit();

    expect(await registry.refreshDetection(WORKSPACE_ID)).toMatchObject({
      kind: "repo",
      topLevel: "/srv/repo",
    });
  });
});

function makeRegistryFor(hosts: Array<[WorkspaceMeta, AgentBackedProvider]>, now?: () => number) {
  const providers = new Map(hosts.map(([workspace, provider]) => [workspace.id, provider]));
  const providerFor = (id: string): AgentBackedProvider => {
    const provider = providers.get(id);
    if (!provider) throw new Error(`workspace not found: ${id}`);
    return provider;
  };
  const manager = {
    list: (): WorkspaceMeta[] => hosts.map(([workspace]) => workspace),
    getActiveId: () => hosts[0]?.[0].id ?? null,
    requireContext: (id: string) => ({ fs: providerFor(id) }),
    getFs: async (id: string) => providerFor(id),
  };
  const broadcast = mock((_channel: string, _event: string, _payload: unknown) => {});
  const registry = new GitRegistry(manager as never, broadcast, null, { now });
  return { registry, broadcast };
}

function laterRepoHost() {
  const base = fakeAgentProvider();
  let initialized = false;
  let detectCalls = 0;
  const provider: AgentBackedProvider = {
    ...base,
    callAgentMethod: async (method: string, params?: unknown) => {
      if (method === GIT_DETECT_METHOD) {
        detectCalls += 1;
        if (!initialized) return { kind: "non-repo" };
      }
      return base.callAgentMethod(method, params);
    },
  };
  return {
    provider,
    init: () => {
      initialized = true;
    },
    detectCalls: () => detectCalls,
  };
}

function noGitHost({ asError = false } = {}) {
  const base = fakeAgentProvider();
  let hasGit = false;
  let detectCalls = 0;
  const provider: AgentBackedProvider = {
    ...base,
    callAgentMethod: async (method: string, params?: unknown) => {
      if (method === GIT_DETECT_METHOD) {
        detectCalls += 1;
        if (!hasGit && asError) {
          throw Object.assign(new Error("git executable not found"), {
            code: AGENT_REQUEST_FAILED_CODE,
            data: { errorKind: "git-missing" },
          });
        }
        if (!hasGit) return { kind: "git-missing" };
      }
      return base.callAgentMethod(method, params);
    },
  };
  return {
    provider,
    installGit: () => {
      hasGit = true;
    },
    detectCalls: () => detectCalls,
  };
}

function fakeAgentProvider(kind: "local" | "ssh" = "ssh"): AgentBackedProvider {
  const fail = async (): Promise<never> => {
    throw new Error("unexpected filesystem provider call");
  };
  return {
    kind,
    readdir: fail,
    stat: fail,
    readFile: fail,
    readAbsolute: fail,
    writeFile: fail,
    createFile: fail,
    mkdir: fail,
    unlink: fail,
    rmdir: fail,
    rename: fail,
    callAgentMethod: async (method: string, params?: unknown) => {
      if (method === GIT_DETECT_METHOD) {
        const cwd = readCwd(params);
        return { kind: "repo", topLevel: cwd, gitDir: `${cwd}/.git` };
      }
      if (method === GIT_RUN_METHOD) {
        const cwd = readCwd(params);
        return { stdout: `${cwd}\n${cwd}/.git\n`, stderr: "", code: 0 };
      }
      if (method === GIT_STATUS_METHOD) return cleanStatus();
      throw new Error(`unexpected agent method: ${method}`);
    },
    onAgentEvent: () => () => {},
    onAgentLifecycle: () => () => {},
    isAgentAvailable: () => true,
  };
}

function readCwd(params: unknown): string {
  if (
    typeof params === "object" &&
    params !== null &&
    typeof (params as { cwd?: unknown }).cwd === "string"
  ) {
    return (params as { cwd: string }).cwd;
  }
  throw new Error("expected git params cwd");
}

function cleanStatus(): GitStatus {
  return {
    merge: [],
    staged: [],
    working: [],
    untracked: [],
    branch: null,
    capabilities: { ...DEFAULT_REPO_CAPABILITIES },
    operationState: DEFAULT_GIT_OPERATION_STATE,
    lastFetchedAt: null,
  };
}
