import {
  type WorkspaceLocation,
  type WorkspaceMeta,
  workspaceLocationKey,
} from "../../../../shared/types/workspace";
import type { SshChannel } from "../../../infra/agent/ssh/channel";
import type { SshControlMaster } from "../../../infra/agent/ssh/master";
import type { EnsureRemoteAgentResult } from "../../../infra/agent/ssh/ssh-bootstrap/index";
import type { GlobalStorage } from "../../../infra/storage/global-storage";
import type { WorkspaceContext } from "../context";
import type { WorkspaceSshBootstrap, WorkspaceSshChannelFactory } from "../manager-support";
import type { WorkspaceHooks } from "./hooks";
import {
  log,
  SSH_REAUTH_BACKOFF_MS,
  sameRemoteHost,
  stopPeerDaemon,
  stopSshAgent,
} from "./remote-support";
import {
  createInitialFsProvider,
  createWorkspaceRemovedError,
  type WorkspaceConnectionState,
} from "./state";
import type { WorkspaceWslTransport } from "./wsl";

export abstract class RemoteConnectionsBase {
  readonly sshChannels = new Map<string, SshChannel>();

  protected readonly stoppingSshChannels = new Set<SshChannel>();

  protected readonly peerDaemonStops = new Map<SshChannel, Promise<void>>();

  protected readonly daemonStopsByLocation = new Map<string, Promise<void>>();

  readonly sshBootstraps = new Map<string, EnsureRemoteAgentResult>();

  protected readonly remoteBootstrapControllers = new Map<string, AbortController>();

  protected readonly sshProviderReady = new Map<string, Promise<void>>();

  protected readonly adoptedSshMasters = new Map<string, SshControlMaster>();

  protected readonly sshReauth = new Map<
    string,
    { controller: AbortController; ready: Promise<void> }
  >();

  protected readonly degradedRecoveryTimers = new Map<string, NodeJS.Timeout>();

  ptyRestoreAfterReauth: ((workspaceId: string) => Promise<void>) | null = null;

  ptyReleaseHeld: ((workspaceId: string) => void) | null = null;

  constructor(
    protected readonly state: WorkspaceConnectionState,
    protected readonly hooks: WorkspaceHooks,
    protected readonly globalStorage: GlobalStorage,
    protected readonly sshChannelFactory: WorkspaceSshChannelFactory,
    protected readonly sshBootstrap: WorkspaceSshBootstrap,
    protected readonly wsl: WorkspaceWslTransport,
  ) {}

  cancelPending(id: string): void {
    this.remoteBootstrapControllers.get(id)?.abort(createWorkspaceRemovedError(id));
    this.cancelSshReauth(id);
    this.clearDegradedRecovery(id);
  }

  stopRemovedAgent(id: string, ctx: WorkspaceContext): void {
    const sshChannel = this.sshChannels.get(id);
    if (sshChannel) {
      this.stoppingSshChannels.add(sshChannel);
      const bootstrap = this.sshBootstraps.get(id);
      const meta = ctx.getMeta();
      const stop = async () => {
        if (!(await stopSshAgent(sshChannel, bootstrap))) this.stopDaemonThroughPeer(meta);
      };
      const pending = this.peerDaemonStops.get(sshChannel);
      const stopping = (pending ? pending.then(stop) : stop()).finally(() => {
        this.stoppingSshChannels.delete(sshChannel);
      });
      this.trackDaemonStop(meta.location, stopping);
    } else {
      this.stopDaemonThroughPeer(ctx.getMeta());
    }
  }

  remove(id: string): void {
    this.sshChannels.delete(id);
    this.sshBootstraps.delete(id);
    this.sshProviderReady.delete(id);
    this.adoptedSshMasters.get(id)?.dispose();
    this.adoptedSshMasters.delete(id);
  }

  close(): void {
    for (const channel of this.sshChannels.values()) {
      channel.dispose();
    }
    this.sshChannels.clear();
    for (const bootstrap of this.sshBootstraps.values()) {
      bootstrap.dispose?.();
    }
    this.sshBootstraps.clear();
    this.sshProviderReady.clear();
    for (const master of this.adoptedSshMasters.values()) {
      master.dispose();
    }
    this.adoptedSshMasters.clear();
  }

  protected stopDaemonThroughPeer(meta: WorkspaceMeta): void {
    const { location } = meta;
    if (location.kind === "local") return;
    const channel = this.connectedPeerChannel(meta);
    if (!channel) return;
    const stop = stopPeerDaemon(channel, location.remotePath);
    this.trackDaemonStop(location, stop);
    const pending = this.peerDaemonStops.get(channel);
    const all = pending ? Promise.all([pending, stop]).then(() => {}) : stop;
    this.peerDaemonStops.set(channel, all);
    void all.finally(() => {
      if (this.peerDaemonStops.get(channel) === all) this.peerDaemonStops.delete(channel);
    });
  }

  protected trackDaemonStop(location: WorkspaceLocation, stop: Promise<unknown>): void {
    const key = workspaceLocationKey(location);
    const pending = this.daemonStopsByLocation.get(key);
    const all = (pending ? Promise.all([pending, stop]) : stop).then(
      () => {},
      () => {},
    );
    this.daemonStopsByLocation.set(key, all);
    void all.then(() => {
      if (this.daemonStopsByLocation.get(key) === all) this.daemonStopsByLocation.delete(key);
    });
  }

  protected async daemonStopped(location: WorkspaceLocation): Promise<void> {
    const key = workspaceLocationKey(location);
    for (;;) {
      const pending = this.daemonStopsByLocation.get(key);
      if (!pending) return;
      await pending;
    }
  }

  protected connectedPeerChannel(meta: WorkspaceMeta): SshChannel | undefined {
    const { location } = meta;
    if (location.kind === "local") return undefined;
    const ids = [meta.task?.parentId, ...this.state.contexts.keys()];
    for (const id of ids) {
      if (id === undefined || id === meta.id) continue;
      const other = this.state.contexts.get(id)?.getMeta().location;
      const channel = this.sshChannels.get(id);
      const status = this.state.connectionStatuses.get(id);
      if (!other || other.kind === "local" || !channel) continue;
      if (status !== "connected" && status !== "unstable") continue;
      if (this.stoppingSshChannels.has(channel)) continue;
      if (!sameRemoteHost(other, location) || other.remotePath === location.remotePath) continue;
      return channel;
    }
    return undefined;
  }

  async ensureRemoteProviderReady(ctx: WorkspaceContext, reauth = false): Promise<void> {
    const meta = ctx.getMeta();
    if (meta.location.kind === "local") {
      return;
    }

    const recovery = this.sshReauth.get(meta.id);
    if (recovery && !reauth) {
      await recovery.ready;
      return;
    }

    const pending = this.sshProviderReady.get(meta.id);
    if (pending) {
      await pending;
      return;
    }

    const ready = this.startRemoteProvider(ctx, meta);
    this.sshProviderReady.set(meta.id, ready);
    try {
      await ready;
    } catch (error) {
      if (this.sshProviderReady.get(meta.id) === ready) {
        this.sshProviderReady.delete(meta.id);
      }
      throw error;
    }
  }

  protected tearDownSshProvider(workspaceId: string, ctx: WorkspaceContext): void {
    this.sshChannels.delete(workspaceId);
    this.sshBootstraps.delete(workspaceId);
    this.sshProviderReady.delete(workspaceId);
    this.hooks.clear(workspaceId);
    ctx.setFsProvider(createInitialFsProvider(ctx.getMeta()));
    this.state.removeShimDir(workspaceId).catch((err: unknown) => {
      log.warn(`shim dir removal failed for ${workspaceId}: ${(err as Error).message}`);
    });
  }

  protected clearDegradedRecovery(workspaceId: string): void {
    clearTimeout(this.degradedRecoveryTimers.get(workspaceId));
    this.degradedRecoveryTimers.delete(workspaceId);
  }

  protected startSshReauth(ctx: WorkspaceContext): void {
    const { id } = ctx.getMeta();
    if (this.sshReauth.has(id)) return;
    const controller = new AbortController();
    const ready = Promise.resolve()
      .then(() => this.retrySshReauth(ctx, controller.signal))
      .then(
        () => {
          if (controller.signal.aborted) throw createWorkspaceRemovedError(id);
          this.sshReauth.delete(id);
          this.ptyRestoreAfterReauth?.(id).catch((error: unknown) => {
            log.warn(`restoreAfterReauth failed for ${id}: ${(error as Error).message}`);
          });
        },
        (error: unknown) => {
          if (controller.signal.aborted) throw createWorkspaceRemovedError(id);
          this.sshReauth.delete(id);
          const cancelled = (error as { code?: string }).code === "ssh.auth-cancelled";
          this.state.broadcastConnectionStatus(id, cancelled ? "disconnected" : "error");
          this.ptyReleaseHeld?.(id);
          throw error;
        },
      );
    this.sshReauth.set(id, { controller, ready });
    void ready.catch(() => {});
  }

  protected async retrySshReauth(ctx: WorkspaceContext, signal: AbortSignal): Promise<void> {
    const { id } = ctx.getMeta();
    for (const [attempt, delay] of SSH_REAUTH_BACKOFF_MS.entries()) {
      if (delay > 0 && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
          };
          const timer = setTimeout(finish, delay);
          timer.unref?.();
          signal.addEventListener("abort", finish, { once: true });
        });
      }
      if (signal.aborted) throw createWorkspaceRemovedError(id);
      try {
        await this.ensureRemoteProviderReady(ctx, true);
        return;
      } catch (error) {
        if (signal.aborted || (error as { code?: string }).code === "ssh.auth-cancelled") {
          throw error;
        }
        log.warn(`reauth attempt ${attempt + 1} failed for ${id}: ${(error as Error).message}`);
        if (attempt === SSH_REAUTH_BACKOFF_MS.length - 1) throw error;
      }
    }
  }

  protected cancelSshReauth(workspaceId: string): void {
    const recovery = this.sshReauth.get(workspaceId);
    if (!recovery) return;
    this.sshReauth.delete(workspaceId);
    recovery.controller.abort();
    this.ptyReleaseHeld?.(workspaceId);
  }

  adoptSshControlMaster(workspaceId: string, master: SshControlMaster): void {
    this.adoptedSshMasters.get(workspaceId)?.dispose();
    this.adoptedSshMasters.set(workspaceId, master);
  }

  protected abstract startRemoteProvider(ctx: WorkspaceContext, meta: WorkspaceMeta): Promise<void>;
}
