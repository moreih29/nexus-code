import {
  attachHostOf,
  type WorkspaceConnectionChangedEvent,
  type WorkspaceLocation,
  type WorkspaceMeta,
  workspaceLocationKey,
} from "../../../shared/types/workspace";
import type { AgentChannel } from "../../infra/agent/channel";
import { createLocalChannel } from "../../infra/agent/channel/local-channel";
import { getAgentBinaryPath, getAgentBinDir } from "../../infra/agent/getAgentBinDir";
import { resolveLocalAgentCommand } from "../../infra/agent/local-agent-resolver";
import {
  removeShimDir as defaultRemoveShimDir,
  writeShimFiles as defaultWriteShimFiles,
  shimDir,
  worktreesDir,
} from "../../infra/agent/runtimeDirs";
import { createSshChannel } from "../../infra/agent/ssh/channel";
import type { SshForwarding } from "../../infra/agent/ssh/forward";
import {
  ensureRemoteLspServer as defaultEnsureRemoteLspServer,
  ensureRemoteAgent,
  REMOTE_AGENT_ROOT,
} from "../../infra/agent/ssh/ssh-bootstrap/index";
import { absoluteRemotePath } from "../../infra/agent/ssh/ssh-bootstrap/manifest";
import { isWindows, loginShell } from "../../infra/platform";
import type { GlobalStorage } from "../../infra/storage/global-storage";
import type { StateService } from "../../infra/storage/state-service";
import type { WorkspaceStorage } from "../../infra/storage/workspace-storage";
import { windowsCliLauncherDir } from "../cli/launchers";
import type { FsProvider } from "../fs/bridge/provider";
import { agentAliasPath } from "../git/domain/helpers/launcher";
import { type HookInfo, WorkspaceHooks } from "./connection/hooks";
import { LocalWorkspaceConnections } from "./connection/local";
import { RemoteWorkspaceConnections } from "./connection/remote";
import { createWorkspaceRemovedError, WorkspaceConnectionState } from "./connection/state";
import { defaultWslTransport, type WorkspaceWslTransport } from "./connection/wsl";
import type { WorkspaceContext } from "./context";

import {
  type BroadcastFn,
  type RemoveShimDirFn,
  resolveRemoteAgentBinaryName,
  type WorkspaceLocalAgentCommandResolver,
  type WorkspaceLocalChannelFactory,
  type WorkspaceSshBootstrap,
  type WorkspaceSshChannelFactory,
  type WorkspaceSshLspBootstrap,
  type WriteShimFilesFn,
} from "./manager-support";

export interface LiveAgentChannel {
  workspaceId: string;
  where: "local" | "ssh";
  channel: AgentChannel;
}

export abstract class WorkspaceManagerBase {
  protected readonly globalStorage: GlobalStorage;

  protected readonly workspaceStorage: WorkspaceStorage;

  protected readonly stateService: StateService;

  protected readonly broadcastFn: BroadcastFn;

  protected readonly sshBootstrap: WorkspaceSshBootstrap;

  protected readonly sshLspBootstrap: WorkspaceSshLspBootstrap;

  protected readonly wsl: WorkspaceWslTransport;

  protected ptySessionCloser: ((workspaceId: string) => void) | null = null;

  protected chatSessionCloser:
    | ((workspaceId: string, channel: AgentChannel | null) => Promise<void>)
    | null = null;

  protected readonly workspaceRemovals = new Map<string, Promise<void>>();

  protected browserCloser: ((workspaceId: string) => Promise<void>) | null = null;

  protected readonly contexts = new Map<string, WorkspaceContext>();

  protected readonly connections: WorkspaceConnectionState;

  protected readonly hooks = new WorkspaceHooks();

  protected readonly local: LocalWorkspaceConnections;

  protected readonly remote: RemoteWorkspaceConnections;

  protected activeId: string | null = null;

  protected selectionVersion = 0;

  constructor(
    globalStorage: GlobalStorage,
    workspaceStorage: WorkspaceStorage,
    stateService: StateService,
    broadcastFn: BroadcastFn,
    sshChannelFactory: WorkspaceSshChannelFactory = createSshChannel,
    sshBootstrap: WorkspaceSshBootstrap = ensureRemoteAgent,
    localChannelFactory: WorkspaceLocalChannelFactory = createLocalChannel,
    localAgentCommandResolver: WorkspaceLocalAgentCommandResolver = resolveLocalAgentCommand,
    sshLspBootstrap: WorkspaceSshLspBootstrap = defaultEnsureRemoteLspServer,
    writeShimFiles: WriteShimFilesFn = defaultWriteShimFiles,
    removeShimDir: RemoveShimDirFn = defaultRemoveShimDir,
    wsl: WorkspaceWslTransport = defaultWslTransport,
  ) {
    this.globalStorage = globalStorage;
    this.workspaceStorage = workspaceStorage;
    this.stateService = stateService;
    this.broadcastFn = broadcastFn;
    this.sshBootstrap = sshBootstrap;
    this.sshLspBootstrap = sshLspBootstrap;
    this.wsl = wsl;
    this.connections = new WorkspaceConnectionState(
      this.contexts,
      broadcastFn,
      writeShimFiles,
      removeShimDir,
    );
    this.local = new LocalWorkspaceConnections(
      this.connections,
      this.hooks,
      localChannelFactory,
      localAgentCommandResolver,
    );
    this.remote = new RemoteWorkspaceConnections(
      this.connections,
      this.hooks,
      globalStorage,
      sshChannelFactory,
      sshBootstrap,
      wsl,
    );
  }

  close(): void {
    for (const [id, ctx] of this.contexts) {
      this.remote.cancelPending(id);
      ctx.close();
      this.contexts.delete(id);
      this.connections.connectionStatuses.delete(id);
    }
    this.local.close();
    this.remote.close();
    this.globalStorage.close();
  }

  list(): WorkspaceMeta[] {
    return Array.from(this.contexts.values()).map((ctx) => ctx.getMeta());
  }

  findByLocation(location: WorkspaceLocation): WorkspaceMeta | null {
    const key = workspaceLocationKey(location);
    for (const ctx of this.contexts.values()) {
      if (workspaceLocationKey(ctx.getMeta().location) === key) {
        return ctx.getMeta();
      }
    }
    return null;
  }

  connectionSnapshot(): WorkspaceConnectionChangedEvent[] {
    return this.connections.connectionSnapshot();
  }

  getActiveId(): string | null {
    return this.activeId;
  }

  async getFs(id: string): Promise<FsProvider> {
    const ctx = this.requireContext(id);
    await this.ensureProviderReady(ctx);
    return ctx.fs;
  }

  async getAgentChannel(id: string): Promise<AgentChannel> {
    if (this.workspaceRemovals.has(id)) throw createWorkspaceRemovedError(id);
    const ctx = this.requireContext(id);
    await this.ensureProviderReady(ctx);
    if (this.workspaceRemovals.has(id) || !this.connections.isLiveContext(id, ctx))
      throw createWorkspaceRemovedError(id);
    const channel = this.local.localChannels.get(id) ?? this.remote.sshChannels.get(id);
    if (!channel) {
      throw new Error(`agent channel not available for workspace: ${id}`);
    }
    return channel;
  }

  getName(id: string): string | null {
    return this.contexts.get(id)?.getMeta().name ?? null;
  }

  isLocal(id: string): boolean {
    return this.contexts.get(id)?.getMeta().location.kind === "local";
  }

  attachHost(id: string): string | null {
    const meta = this.contexts.get(id)?.getMeta();
    return meta ? attachHostOf(meta.location) : null;
  }

  requireContext(id: string): WorkspaceContext {
    const ctx = this.contexts.get(id);
    if (!ctx) {
      throw new Error(`workspace not found: ${id}`);
    }
    return ctx;
  }

  getHookInfo(workspaceId: string): HookInfo | null {
    return this.hooks.getHookInfo(workspaceId);
  }

  getSpawnHookInfo(workspaceId: string, channel: AgentChannel): Promise<HookInfo | null> {
    return this.local.getSpawnHookInfo(
      workspaceId,
      channel,
      () => this.local.localChannels.get(workspaceId) ?? this.remote.sshChannels.get(workspaceId),
    );
  }

  getWrapperBinDir(workspaceId: string): string | null {
    const ctx = this.contexts.get(workspaceId);
    if (!ctx) return null;
    const meta = ctx.getMeta();
    if (meta.location.kind === "local") {
      if (isWindows()) return windowsCliLauncherDir();
      return getAgentBinDir();
    }
    const bootstrap = this.remote.sshBootstraps.get(workspaceId);
    if (!bootstrap) return null;
    return bootstrap.remoteBinDir;
  }

  getWrapperAgentBin(workspaceId: string): string | null {
    const ctx = this.contexts.get(workspaceId);
    if (!ctx) return null;
    const meta = ctx.getMeta();
    if (meta.location.kind === "local") {
      const localAppData = process.env.LOCALAPPDATA;
      const alias =
        process.windowsStore && localAppData
          ? agentAliasPath(process.execPath, localAppData)
          : null;
      return alias ?? getAgentBinaryPath() ?? null;
    }
    const bootstrap = this.remote.sshBootstraps.get(workspaceId);
    if (!bootstrap) return null;
    const { remoteBinDir, platform } = bootstrap;
    const binaryName = resolveRemoteAgentBinaryName(platform);
    if (!binaryName) return null;
    return `${remoteBinDir}/${binaryName}`;
  }

  getWrapperShimDir(workspaceId: string): string | null {
    const ctx = this.contexts.get(workspaceId);
    if (!ctx) return null;
    const meta = ctx.getMeta();
    if (meta.location.kind === "local") {
      return shimDir(workspaceId);
    }
    const bootstrap = this.remote.sshBootstraps.get(workspaceId);
    if (!bootstrap) return null;
    return bootstrap.remoteShimDir ?? null;
  }

  getWrapperShell(workspaceId: string): string | null {
    const ctx = this.contexts.get(workspaceId);
    if (!ctx) return null;
    const meta = ctx.getMeta();
    if (meta.location.kind === "local") {
      if (isWindows()) return null;
      return loginShell();
    }
    const bootstrap = this.remote.sshBootstraps.get(workspaceId);
    if (!bootstrap) return null;
    return bootstrap.remoteShell ?? null;
  }

  getWorktreesRoot(workspaceId: string): string | null {
    const meta = this.contexts.get(workspaceId)?.getMeta();
    if (!meta) return null;
    if (meta.location.kind === "local") return worktreesDir();
    const bootstrap = this.remote.sshBootstraps.get(workspaceId);
    if (!bootstrap) return null;
    return absoluteRemotePath(bootstrap.remoteHome, `${REMOTE_AGENT_ROOT}/worktrees`);
  }

  async tryGetAgentChannel(id: string): Promise<AgentChannel | null> {
    if (!this.contexts.has(id) || this.workspaceRemovals.has(id)) return null;
    return this.getAgentChannel(id);
  }

  liveAgentChannels(): LiveAgentChannel[] {
    const live: LiveAgentChannel[] = [];
    for (const [workspaceId, channel] of this.local.localChannels) {
      live.push({ workspaceId, where: "local", channel });
    }
    for (const [workspaceId, channel] of this.remote.sshChannels) {
      const status = this.connections.connectionStatuses.get(workspaceId);
      if (status === "connected" || status === "unstable") {
        live.push({ workspaceId, where: "ssh", channel });
      }
    }
    return live;
  }

  async peekAgentChannel(id: string): Promise<AgentChannel | null> {
    const ctx = this.contexts.get(id);
    if (!ctx) return null;
    if (ctx.getMeta().location.kind === "local") return this.getAgentChannel(id);
    const status = this.connections.connectionStatuses.get(id);
    if (status !== "connected" && status !== "unstable") return null;
    return this.remote.sshChannels.get(id) ?? null;
  }

  getSshForwarding(id: string): SshForwarding | null {
    const location = this.contexts.get(id)?.getMeta().location;
    if (location?.kind !== "ssh") return null;
    const status = this.connections.connectionStatuses.get(id);
    const bootstrap = this.remote.sshBootstraps.get(id);
    const connected = status === "connected" || status === "unstable";
    const { host, user, port, identityFile } = location;
    return {
      host,
      connecting: status === "connecting" || status === "reconnecting",
      target:
        connected && bootstrap
          ? { host, user, port, identityFile, controlPath: bootstrap.controlPath }
          : null,
    };
  }

  setPtySessionCloser(closer: (workspaceId: string) => void): void {
    this.ptySessionCloser = closer;
  }

  setPtyHeldCallbacks(
    restoreAfterReauth: (workspaceId: string) => Promise<void>,
    releaseHeld: (workspaceId: string) => void,
  ): void {
    this.remote.ptyRestoreAfterReauth = restoreAfterReauth;
    this.remote.ptyReleaseHeld = releaseHeld;
  }

  setBrowserCloser(closer: (workspaceId: string) => Promise<void>): void {
    this.browserCloser = closer;
  }

  onProviderReady(listener: (workspaceId: string, provider: FsProvider) => void): () => void {
    return this.connections.onProviderReady(listener);
  }

  protected abstract ensureProviderReady(ctx: WorkspaceContext): Promise<void>;
}
