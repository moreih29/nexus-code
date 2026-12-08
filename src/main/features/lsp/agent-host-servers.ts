import { randomUUID } from "node:crypto";
import { LSP_CLIENT_CAPABILITIES } from "../../../shared/lsp";
import {
  type LspServerSpec,
  resolveLspPreset,
  resolveLspPresetLanguageId,
} from "../../../shared/lsp/config";
import type { LspStopReason } from "../../../shared/lsp/status";
import { LSP_DEFAULT_IDLE_MS } from "../../../shared/util/timing-constants";
import type { AgentChannel } from "../../infra/agent/channel";
import { LSP_BOOTSTRAP_PROGRESS_EVENT } from "../../infra/agent/ssh/ssh-bootstrap/index";
import { AgentLspHostBase } from "./agent-host-base";
import {
  type AgentSpawnResult,
  bundledServerInfo,
  type LspServerCommand,
  LspServerNotFoundError,
  type PendingSpawn,
  resolveLocalLspCommand,
  STOP_REASON_TEXT,
} from "./agent-host-support";
import { AgentLspServer } from "./agent-lsp-server";
import { parseFindBinaryResult, parseServerCapabilities, parseSpawnResult } from "./payloads";

export abstract class AgentLspHostServers extends AgentLspHostBase {
  protected async getOrCreateServer(
    workspaceId: string,
    languageId: string,
    workspaceRoot: string,
  ): Promise<AgentLspServer | null> {
    const preset = resolveLspPreset(languageId);
    const presetLanguageId = resolveLspPresetLanguageId(languageId);
    if (!preset || !presetLanguageId) return null;

    if (!this.isLanguageEnabled(workspaceId, presetLanguageId)) return null;
    if (this.status.hasGivenUp(workspaceId, presetLanguageId)) return null;

    const existing = this.workspaceServers.get(workspaceId)?.get(presetLanguageId);
    if (existing) return existing;

    const key = `${workspaceId}\0${presetLanguageId}`;
    const pending = this.serverStartups.get(key);
    if (pending) return pending.promise;

    this.evictLruWorkspaceIfNeeded(workspaceId);

    const controller = new AbortController();
    const promise = Promise.resolve()
      .then(() =>
        this.spawnServer(workspaceId, presetLanguageId, workspaceRoot, preset, controller.signal),
      )
      .catch((error: unknown) => {
        if (controller.signal.aborted) return null;
        this.handleSpawnFailure(workspaceId, presetLanguageId, error);
        throw error;
      })
      .finally(() => {
        if (this.serverStartups.get(key)?.controller === controller)
          this.serverStartups.delete(key);
      });
    this.serverStartups.set(key, {
      workspaceId,
      languageId: presetLanguageId,
      controller,
      promise,
    });
    return promise;
  }

  protected handleSpawnFailure(workspaceId: string, languageId: string, error: unknown): void {
    if (this.disposed) return;
    const message = error instanceof Error ? error.message : String(error);
    const retry = this.status.failed(workspaceId, languageId, `Failed to start: ${message}`, {
      didNotStart: true,
      ...(error instanceof LspServerNotFoundError ? { missingBinary: error.binary } : {}),
    });
    this.emit("workspaceLspReset", {
      workspaceId,
      languageId,
      reason: "failed to start",
      ...(retry ? { reopen: true } : {}),
    });
  }

  protected touchWorkspace(workspaceId: string): void {
    this.workspaceLastActivity.set(workspaceId, Date.now());
  }

  protected evictLruWorkspaceIfNeeded(activeWorkspaceId: string): void {
    if (this.workspaceServers.has(activeWorkspaceId)) return;
    while (this.workspaceServers.size >= this.maxActiveWorkspaces()) {
      const lru = this.leastRecentlyUsedWorkspace(activeWorkspaceId);
      if (!lru) return;
      this.disposeWorkspaceServers(lru, "evicted");
    }
  }

  protected leastRecentlyUsedWorkspace(exceptWorkspaceId: string | null): string | null {
    let lruWorkspaceId: string | null = null;
    let lruTime = Number.POSITIVE_INFINITY;
    for (const wsId of this.workspaceServers.keys()) {
      if (wsId === exceptWorkspaceId) continue;
      const t = this.workspaceLastActivity.get(wsId) ?? 0;
      if (t < lruTime) {
        lruTime = t;
        lruWorkspaceId = wsId;
      }
    }
    return lruWorkspaceId;
  }

  protected disposeWorkspaceServers(
    workspaceId: string,
    stop: LspStopReason,
    options?: {
      languageId?: string;
      reopen?: boolean;
      updateStatus?: boolean;
    },
  ): void {
    const servers = this.workspaceServers.get(workspaceId);
    if (!servers) return;

    const reason = STOP_REASON_TEXT[stop];
    const targetLanguageId = options?.languageId;
    if (options?.updateStatus !== false) {
      for (const languageId of servers.keys()) {
        if (!targetLanguageId || languageId === targetLanguageId) {
          this.status.stopped(workspaceId, languageId, stop, reason);
        }
      }
    }

    if (targetLanguageId) {
      const server = servers.get(targetLanguageId);
      if (!server) return;
      this.diagnosticsDebouncer.clearForServer(server.workspaceId, server.languageId);
      this.dropUriOwnershipForServer(server.workspaceId, server.languageId);
      this.serversById.delete(this.serverIdKey(server.channel, server.serverId));
      server.dispose();
      servers.delete(targetLanguageId);
      const serverKey = `${workspaceId}\0${targetLanguageId}`;
      this.serverTimeoutCount.delete(serverKey);
      this.serverSpawnedAt.delete(serverKey);
      if (servers.size === 0) {
        this.workspaceServers.delete(workspaceId);
        this.workspaceLastActivity.delete(workspaceId);
      }
      this.emit("workspaceLspReset", {
        workspaceId,
        languageId: targetLanguageId,
        reason,
        ...(options?.reopen ? { reopen: true } : {}),
      });
    } else {
      for (const server of servers.values()) {
        this.diagnosticsDebouncer.clearForServer(server.workspaceId, server.languageId);
        this.dropUriOwnershipForServer(server.workspaceId, server.languageId);
        this.serversById.delete(this.serverIdKey(server.channel, server.serverId));
        server.dispose();
        const serverKey = `${workspaceId}\0${server.languageId}`;
        this.serverTimeoutCount.delete(serverKey);
        this.serverSpawnedAt.delete(serverKey);
      }
      this.workspaceServers.delete(workspaceId);
      this.workspaceLastActivity.delete(workspaceId);
      this.emit("workspaceLspReset", { workspaceId, reason });
    }
  }

  protected async spawnServer(
    workspaceId: string,
    presetLanguageId: string,
    workspaceRoot: string,
    preset: LspServerSpec,
    signal: AbortSignal,
  ): Promise<AgentLspServer | null> {
    if (signal.aborted) return null;
    this.status.starting(workspaceId, presetLanguageId);
    const channel = await this.workspaceManager.getAgentChannel(workspaceId);
    await channel.ready;
    if (signal.aborted) return null;

    const command = preset.system
      ? await this.findSystemServer(channel, presetLanguageId, workspaceRoot, preset)
      : await this.resolveServerCommand(workspaceId, presetLanguageId, preset);
    if (signal.aborted) return null;

    this.subscribeChannel(channel);
    const initializationOptions = this.initializationOptionsFor(presetLanguageId, preset);
    this.storeInitializationOptions(workspaceId, presetLanguageId, initializationOptions);

    const correlationId = randomUUID();
    const pendingSpawn: PendingSpawn = {
      channel,
      workspaceId,
      languageId: presetLanguageId,
      correlationId,
      signal,
    };
    this.pendingSpawnByCorrelation.set(correlationId, pendingSpawn);

    let serverId: string | undefined;
    const request = channel
      .call<AgentSpawnResult>("lsp.spawn", {
        workspaceId,
        languageId: presetLanguageId,
        binaryPath: command.binaryPath,
        args: [...command.args],
        ...(command.env ? { env: command.env } : {}),
        workspaceRoot,
        idleTimeoutMs: LSP_DEFAULT_IDLE_MS,
        correlationId,
        capabilities: LSP_CLIENT_CAPABILITIES,
        ...(initializationOptions !== undefined ? { initializationOptions } : {}),
      })
      .then(async (result) => {
        const spawned = parseSpawnResult(result);
        serverId = spawned.serverId;
        const server = new AgentLspServer({
          channel,
          serverId,
          workspaceId,
          languageId: presetLanguageId,
          capabilities: parseServerCapabilities(result.capabilities),
        });
        if (signal.aborted) {
          await server.dispose();
          return null;
        }
        this.rememberServer(server);
        this.status.running(
          workspaceId,
          presetLanguageId,
          spawned.serverInfo ?? (preset.system ? undefined : bundledServerInfo(preset)),
        );
        return server;
      });
    this.serverSpawnRequests.add(request);
    try {
      return await request;
    } finally {
      this.serverSpawnRequests.delete(request);
      this.pendingSpawnByCorrelation.delete(correlationId);
      if (serverId) this.pendingSpawnByServerId.delete(this.serverIdKey(channel, serverId));
    }
  }

  protected async findSystemServer(
    channel: AgentChannel,
    languageId: string,
    workspaceRoot: string,
    preset: LspServerSpec,
  ): Promise<LspServerCommand> {
    const userPath = this.serverPathFor(languageId);
    const found = parseFindBinaryResult(
      await channel.call("lsp.findBinary", {
        name: preset.binary,
        ...(userPath ? { path: userPath } : {}),
        dir: workspaceRoot,
      }),
    );
    if (!found.path) throw new LspServerNotFoundError(preset.binary, userPath);
    return {
      binaryPath: found.path,
      args: preset.args,
      ...(found.envPath ? { env: { PATH: found.envPath } } : {}),
    };
  }

  protected async resolveServerCommand(
    workspaceId: string,
    languageId: string,
    preset: LspServerSpec,
  ): Promise<LspServerCommand> {
    const remote = await this.workspaceManager.ensureRemoteLspServer?.(
      workspaceId,
      {
        binaryName: preset.binary,
        languageId,
        args: preset.args,
      },
      (event) => {
        this.emit(LSP_BOOTSTRAP_PROGRESS_EVENT, {
          workspaceId,
          languageId,
          ...event,
        });
      },
    );
    if (remote) return remote;
    return resolveLocalLspCommand(preset);
  }
}
