import { createAbortError } from "../../../../shared/abort";
import { type WorkspaceMeta, workspaceLocationKey } from "../../../../shared/types/workspace";
import type { SshChannel } from "../../../infra/agent/ssh/channel";
import type {
  EnsureRemoteAgentResult,
  LspBootstrapProgressEvent,
} from "../../../infra/agent/ssh/ssh-bootstrap/index";
import { createFsProvider } from "../../fs/bridge/create-provider";
import type { WorkspaceContext } from "../context";
import type { HookInfo } from "./hooks";
import { RemoteConnectionsLifecycle } from "./remote-lifecycle";

import { log, sshChannelOptionsFromLocation } from "./remote-support";
import { createWorkspaceRemovedError } from "./state";

export class RemoteWorkspaceConnections extends RemoteConnectionsLifecycle {
  protected async startRemoteProvider(ctx: WorkspaceContext, meta: WorkspaceMeta): Promise<void> {
    const location = meta.location;
    if (location.kind === "local") {
      return;
    }

    this.state.broadcastConnectionStatus(meta.id, "connecting");
    await this.daemonStopped(location);
    if (!this.state.isLiveContext(meta.id, ctx)) throw createWorkspaceRemovedError(meta.id);
    const adoptedMaster = this.adoptedSshMasters.get(meta.id);
    this.adoptedSshMasters.delete(meta.id);
    const controller = new AbortController();
    this.remoteBootstrapControllers.set(meta.id, controller);
    const signal = controller.signal;
    let bootstrap: EnsureRemoteAgentResult;
    const onProgress = (event: LspBootstrapProgressEvent) => {
      if (!signal.aborted) this.state.broadcastConnectionProgress(meta.id, event);
    };
    try {
      bootstrap =
        location.kind === "wsl"
          ? await this.wsl.bootstrap(
              {
                distro: location.distro,
                remotePath: location.remotePath,
                cachedRemoteArch: location.remoteArch,
                workspaceId: meta.id,
                signal,
              },
              { onProgress },
            )
          : await this.sshBootstrap(
              {
                host: location.host,
                user: location.user,
                port: location.port,
                identityFile: location.identityFile,
                authMode: location.authMode,
                remotePath: location.remotePath,
                cachedRemoteArch: location.remoteArch,
                controlPath: adoptedMaster?.controlPath,
                workspaceId: meta.id,
                signal,
              },
              { onProgress },
            );
    } catch (error) {
      adoptedMaster?.dispose();
      if (!this.state.isLiveContext(meta.id, ctx)) throw createWorkspaceRemovedError(meta.id);
      if (!this.sshReauth.has(meta.id)) this.state.broadcastConnectionStatus(meta.id, "error");
      throw error;
    } finally {
      this.remoteBootstrapControllers.delete(meta.id);
    }
    if (adoptedMaster && !bootstrap.dispose) {
      bootstrap = { ...bootstrap, dispose: () => adoptedMaster.dispose() };
    }
    if (!this.state.isLiveContext(meta.id, ctx)) {
      bootstrap.dispose?.();
      throw createWorkspaceRemovedError(meta.id);
    }
    let providerMeta = ctx.getMeta();
    const currentLocation = providerMeta.location;
    if (
      currentLocation.kind === "local" ||
      workspaceLocationKey(currentLocation) !== workspaceLocationKey(location)
    ) {
      bootstrap.dispose?.();
      this.state.broadcastConnectionStatus(meta.id, "disconnected");
      throw createAbortError(`Workspace ${meta.id} moved while its agent was starting`);
    }
    if (!currentLocation.remoteArch) {
      providerMeta = {
        ...providerMeta,
        location:
          currentLocation.kind === "wsl"
            ? { ...currentLocation, remoteArch: { os: "linux", arch: bootstrap.platform.arch } }
            : { ...currentLocation, remoteArch: bootstrap.platform },
      };
      this.globalStorage.updateWorkspace(meta.id, { location: providerMeta.location });
      ctx.setMeta(providerMeta);
      this.state.broadcastFn("workspace", "changed", providerMeta);
    }
    if (!this.state.isLiveContext(meta.id, ctx)) {
      bootstrap.dispose?.();
      throw createWorkspaceRemovedError(meta.id);
    }
    let channel: SshChannel;
    try {
      channel =
        location.kind === "wsl"
          ? this.wsl.createChannel({
              distro: location.distro,
              remoteCommand: bootstrap.remoteCommand,
            })
          : this.sshChannelFactory(
              sshChannelOptionsFromLocation(
                { ...location, remoteArch: bootstrap.platform },
                bootstrap.remoteCommand,
                bootstrap.controlPath,
              ),
            );
    } catch (error) {
      bootstrap.dispose?.();
      if (!this.sshReauth.has(meta.id)) this.state.broadcastConnectionStatus(meta.id, "error");
      throw error;
    }
    this.sshBootstraps.set(meta.id, bootstrap);
    this.sshChannels.set(meta.id, channel);
    let installed = false;
    let bootFailure: Error | undefined;
    const disposeLifecycleListener = channel.onLifecycle((event) => {
      if (installed) this.handleSshChannelLifecycle(meta.id, channel, event);
      else if (event.type === "failure") bootFailure = event.error;
      else if (event.type === "exit" || event.type === "held-then-expired") {
        bootFailure = new Error("Agent connection ended during provider setup");
      }
    });

    const checkBoot = () => {
      if (!this.state.isLiveContext(meta.id, ctx)) throw createWorkspaceRemovedError(meta.id);
      if (bootFailure) throw bootFailure;
    };
    let shimStarted = false;
    try {
      await channel.ready;
      checkBoot();

      let info: HookInfo | null;
      try {
        info = await this.hooks.readHookInfo(meta.id, channel);
      } catch (error) {
        checkBoot();
        log.warn(`agent hook setup failed for ${meta.id}: ${(error as Error).message}`);
        throw new Error(`Agent hook setup failed: ${(error as Error).message}`, { cause: error });
      }
      checkBoot();
      if (this.sshChannels.get(meta.id) === channel) this.hooks.cacheHookInfo(meta.id, info);

      shimStarted = true;
      try {
        await this.state.writeShimFiles(meta.id);
      } catch (error) {
        log.warn(
          `shim file write failed for ${meta.id}; shell PATH priority may be degraded: ${(error as Error).message}`,
        );
      }
      checkBoot();
    } catch (error) {
      disposeLifecycleListener();
      if (shimStarted) this.state.removeShimDirQuietly(meta.id);
      if (!this.state.isLiveContext(meta.id, ctx)) throw createWorkspaceRemovedError(meta.id);
      this.sshChannels.delete(meta.id);
      this.sshBootstraps.delete(meta.id);
      this.hooks.clear(meta.id);
      channel.dispose();
      bootstrap.dispose?.();
      if (!this.sshReauth.has(meta.id)) this.state.broadcastConnectionStatus(meta.id, "error");
      throw error;
    }

    installed = true;
    const provider = createFsProvider(providerMeta, channel);
    ctx.setFsProvider(provider, () => {
      disposeLifecycleListener();
      if (!this.stoppingSshChannels.has(channel)) {
        channel.dispose();
        bootstrap.dispose?.();
      }
      if (this.sshChannels.get(meta.id) === channel) {
        this.sshChannels.delete(meta.id);
      }
      this.sshBootstraps.delete(meta.id);
      this.sshProviderReady.delete(meta.id);
      const status = this.state.connectionStatuses.get(meta.id);
      if (status !== "error" && status !== "held-then-expired") {
        this.state.broadcastConnectionStatus(meta.id, "disconnected");
      }
    });
    this.state.broadcastConnectionStatus(meta.id, "connected");
    this.state.notifyProviderReady(meta.id, provider);
  }
}
