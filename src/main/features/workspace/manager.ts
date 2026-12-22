import type { LspBootstrapProgressEvent } from "../../infra/agent/ssh/ssh-bootstrap/index";
import { createInitialFsProvider } from "./connection/state";
import { WorkspaceContext } from "./context";

export type { HookInfo } from "./connection/hooks";
export type { WorkspaceWslTransport } from "./connection/wsl";

import { WorkspaceManagerEdits } from "./manager-edits";
import { log, shouldAutoConnect } from "./manager-support";

export class WorkspaceManager extends WorkspaceManagerEdits {
  async init(): Promise<void> {
    const metas = this.globalStorage.listWorkspaces();
    for (const meta of metas) {
      this.workspaceStorage.openForWorkspace(meta.id);
      const ctx = new WorkspaceContext(meta, this.workspaceStorage, createInitialFsProvider(meta));
      this.contexts.set(meta.id, ctx);
    }

    const savedId = this.stateService.getState().lastActiveWorkspaceId;
    let nextActiveId: string | null = null;
    if (savedId && this.contexts.has(savedId)) {
      nextActiveId = savedId;
    } else if (metas.length > 0) {
      nextActiveId = metas[0].id;
    }

    if (!nextActiveId) {
      return;
    }

    const ctx = this.requireContext(nextActiveId);
    this.activeId = nextActiveId;
    if (savedId !== nextActiveId) {
      this.stateService.setState({ lastActiveWorkspaceId: nextActiveId });
    }
    if (shouldAutoConnect(ctx.getMeta())) {
      void this.ensureProviderReady(ctx).catch((error) => {
        log.error(`initial provider bootstrap failed: ${(error as Error).message}`);
      });
    }
  }

  remove(id: string): Promise<void> {
    const pending = this.workspaceRemovals.get(id);
    if (pending) return pending;
    const ctx = this.contexts.get(id);
    if (!ctx) return Promise.resolve();
    const removal = this.removeWorkspace(id, ctx).finally(() => this.workspaceRemovals.delete(id));
    this.workspaceRemovals.set(id, removal);
    return removal;
  }

  protected async removeWorkspace(id: string, ctx: WorkspaceContext): Promise<void> {
    const taskRemovals = this.list()
      .filter((task) => task.task?.parentId === id)
      .map((task) => this.remove(task.id));

    this.ptySessionCloser?.(id);
    this.remote.cancelPending(id);
    if (this.chatSessionCloser) {
      const status = this.connections.connectionStatuses.get(id);
      const channel =
        this.local.localChannels.get(id) ??
        (status === "connected" || status === "unstable"
          ? this.remote.sshChannels.get(id)
          : undefined);
      const closingChats = this.chatSessionCloser(id, channel ?? null).catch((error: unknown) => {
        log.warn(`chat cleanup failed for removed workspace ${id}: ${String(error)}`);
      });
      await Promise.all([...taskRemovals, closingChats]);
    }

    if (this.browserCloser) {
      void this.browserCloser(id).catch((err: unknown) => {
        log.warn(`browser closer failed for ${id}: ${(err as Error).message}`);
      });
    }

    this.remote.stopRemovedAgent(id, ctx);

    ctx.close();
    this.contexts.delete(id);
    this.local.remove(id);
    this.remote.remove(id);
    this.hooks.clear(id);
    this.connections.removeShimDirQuietly(id);
    this.globalStorage.removeWorkspace(id);
    void this.workspaceStorage.removeForWorkspace(id);

    if (this.activeId === id) {
      const remaining = this.list().filter((workspace) => !workspace.task);
      this.activeId = remaining.length > 0 ? remaining[0].id : null;
      this.stateService.setState({ lastActiveWorkspaceId: this.activeId ?? undefined });
    }

    this.broadcastFn("workspace", "removed", { id });
    this.connections.connectionStatuses.delete(id);
  }

  async activate(id: string): Promise<void> {
    const ctx = this.requireContext(id);
    this.stateService.setState({ lastActiveWorkspaceId: id });
    this.activeId = id;
    const version = ++this.selectionVersion;

    await this.ensureProviderReady(ctx);
    if (version === this.selectionVersion && this.contexts.get(id) === ctx) {
      this.touchLastOpened(id);
    }
  }

  async connect(id: string): Promise<void> {
    await this.ensureProviderReady(this.requireContext(id));
  }

  async ensureRemoteLspServer(
    workspaceId: string,
    request: {
      readonly binaryName: string;
      readonly languageId: string;
      readonly args: readonly string[];
    },
    onProgress?: (event: LspBootstrapProgressEvent) => void,
  ): Promise<{ readonly binaryPath: string; readonly args: readonly string[] } | null> {
    const ctx = this.requireContext(workspaceId);
    const meta = ctx.getMeta();
    if (meta.location.kind === "local") {
      return null;
    }

    await this.ensureProviderReady(ctx);
    const refreshedMeta = ctx.getMeta();
    if (refreshedMeta.location.kind === "local") {
      return null;
    }

    if (refreshedMeta.location.kind === "wsl") {
      const result = await this.wsl.lspBootstrap(
        {
          distro: refreshedMeta.location.distro,
          remotePath: refreshedMeta.location.remotePath,
          cachedRemoteArch: refreshedMeta.location.remoteArch,
          binaryName: request.binaryName,
          languageId: request.languageId,
        },
        { onProgress },
      );
      return { binaryPath: result.binaryPath, args: result.args };
    }

    const bootstrap = this.remote.sshBootstraps.get(workspaceId);
    const result = await this.sshLspBootstrap(
      {
        host: refreshedMeta.location.host,
        user: refreshedMeta.location.user,
        port: refreshedMeta.location.port,
        identityFile: refreshedMeta.location.identityFile,
        authMode: refreshedMeta.location.authMode,
        remotePath: refreshedMeta.location.remotePath,
        cachedRemoteArch: refreshedMeta.location.remoteArch,
        controlPath: bootstrap?.controlPath,
        binaryName: request.binaryName,
        languageId: request.languageId,
      },
      { onProgress },
    );
    result.dispose?.();
    return { binaryPath: result.binaryPath, args: result.args };
  }

  protected async ensureProviderReady(ctx: WorkspaceContext): Promise<void> {
    const meta = ctx.getMeta();
    if (meta.location.kind === "local") {
      await this.local.ensureLocalProviderReady(ctx);
      return;
    }
    await this.remote.ensureRemoteProviderReady(ctx);
  }
}
