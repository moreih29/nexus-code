import { ConfigurationParamsSchema, type LspServerEventMethod } from "../../../shared/lsp";
import type { LspServerSpec } from "../../../shared/lsp/config";
import type { LspStopReason } from "../../../shared/lsp/status";
import {
  LSP_CONSECUTIVE_TIMEOUT_LIMIT,
  LSP_MAX_ACTIVE_WORKSPACES,
  LSP_SERVER_WEDGE_GRACE_MS,
} from "../../../shared/util/timing-constants";
import type { AgentChannel } from "../../infra/agent/channel";
import {
  type AgentLspHostOptions,
  type AgentLspWorkspaceManager,
  DIAGNOSTICS_DEBOUNCE_MS,
  DIAGNOSTICS_LEADING_IDLE_MS,
  type EventCallback,
  log,
  type PendingServerRequest,
  type PendingSpawn,
  type ServerContext,
  type ServerStartup,
} from "./agent-host-support";
import type { AgentLspServer } from "./agent-lsp-server";
import { flattenInitializationOptions, lookupFlattenedConfig } from "./config-store";
import { DiagnosticsDebouncer } from "./diagnostics-debouncer";
import { LspServerStatusTracker } from "./server-status";

export abstract class AgentLspHostBase {
  protected readonly listeners = new Map<string, Set<EventCallback>>();

  protected readonly workspaceServers = new Map<string, Map<string, AgentLspServer>>();

  protected readonly serversById = new Map<string, AgentLspServer>();

  protected readonly channelKeys = new WeakMap<AgentChannel, number>();

  protected nextChannelKey = 0;

  protected readonly serverStartups = new Map<string, ServerStartup>();

  protected readonly serverSpawnRequests = new Set<Promise<AgentLspServer | null>>();

  protected readonly uriIndex = new Map<string, Map<string, string>>();

  protected readonly configurationStore = new Map<string, Map<string, Map<string, unknown>>>();

  protected readonly pendingServerRequests = new Map<string, PendingServerRequest>();

  protected readonly channelDisposers = new Map<AgentChannel, Array<() => void>>();

  protected readonly pendingSpawnByCorrelation = new Map<string, PendingSpawn>();

  protected readonly pendingSpawnByServerId = new Map<string, PendingSpawn>();

  protected readonly diagnosticsDebouncer = new DiagnosticsDebouncer({
    debounceMs: DIAGNOSTICS_DEBOUNCE_MS,
    leadingIdleMs: DIAGNOSTICS_LEADING_IDLE_MS,
    emit: (payload) => this.emit("diagnostics", payload),
  });

  protected readonly workspaceLastActivity = new Map<string, number>();

  protected readonly serverTimeoutCount = new Map<string, number>();

  protected readonly serverSpawnedAt = new Map<string, number>();

  protected readonly maxActiveWorkspaces: () => number;

  protected readonly initializationOptionsFor: (
    languageId: string,
    preset: LspServerSpec,
  ) => unknown;

  protected readonly serverPathFor: (languageId: string) => string | undefined;

  protected readonly isLanguageEnabled: (workspaceId: string, languageId: string) => boolean;

  protected readonly status = new LspServerStatusTracker((status) =>
    this.emit("serverStatus", status),
  );

  protected nextServerRequestId = 1;

  protected disposed = false;

  protected static readonly NOTIFICATION_METHODS = new Set([
    "didOpen",
    "didChange",
    "didSave",
    "didClose",
  ]);

  constructor(
    protected readonly workspaceManager: AgentLspWorkspaceManager,
    options: AgentLspHostOptions = {},
  ) {
    const maxActiveWorkspaces = options.maxActiveWorkspaces ?? LSP_MAX_ACTIVE_WORKSPACES;
    this.maxActiveWorkspaces =
      typeof maxActiveWorkspaces === "function" ? maxActiveWorkspaces : () => maxActiveWorkspaces;
    this.initializationOptionsFor =
      options.initializationOptions ?? ((_languageId, preset) => preset.initializationOptions);
    this.serverPathFor = options.serverPath ?? (() => undefined);
    this.isLanguageEnabled = options.isLanguageEnabled ?? (() => true);
  }

  notify(method: string, args: unknown): void {
    if (this.disposed) return;
    if (method === "fsChanged") {
      return;
    }
    void args;
  }

  respondServerRequest(id: string | number, result: unknown): void {
    this.sendServerRequestResponse(id, { result });
  }

  rejectServerRequest(id: string | number, message: string): void {
    this.sendServerRequestResponse(id, {
      error: { code: -32603, message },
    });
  }

  on(event: string, cb: EventCallback): () => void {
    let listeners = this.listeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(event, listeners);
    }
    listeners.add(cb);
    return () => listeners?.delete(cb);
  }

  isAlive(): boolean {
    return !this.disposed;
  }

  protected rememberServer(server: AgentLspServer): void {
    let workspaceServers = this.workspaceServers.get(server.workspaceId);
    if (!workspaceServers) {
      workspaceServers = new Map();
      this.workspaceServers.set(server.workspaceId, workspaceServers);
    }
    workspaceServers.set(server.languageId, server);
    this.serversById.set(this.serverIdKey(server.channel, server.serverId), server);
    const serverKey = `${server.workspaceId}\0${server.languageId}`;
    this.serverSpawnedAt.set(serverKey, Date.now());
    this.serverTimeoutCount.delete(serverKey);
  }

  protected findServer(
    workspaceId: string,
    uri: string,
  ): { server: AgentLspServer; context: ServerContext } | null {
    const presetLanguageId = this.uriIndex.get(workspaceId)?.get(uri);
    if (!presetLanguageId) return null;
    const server = this.workspaceServers.get(workspaceId)?.get(presetLanguageId);
    return server ? { server, context: { workspaceId, languageId: presetLanguageId } } : null;
  }

  protected recordUriOwnership(workspaceId: string, uri: string, presetLanguageId: string): void {
    let workspaceMap = this.uriIndex.get(workspaceId);
    if (!workspaceMap) {
      workspaceMap = new Map();
      this.uriIndex.set(workspaceId, workspaceMap);
    }
    workspaceMap.set(uri, presetLanguageId);
  }

  protected dropUriOwnership(workspaceId: string, uri: string): void {
    const workspaceMap = this.uriIndex.get(workspaceId);
    if (!workspaceMap) return;
    workspaceMap.delete(uri);
    if (workspaceMap.size === 0) this.uriIndex.delete(workspaceId);
  }

  protected emitServerEvent(context: ServerContext, method: LspServerEventMethod, params: unknown) {
    this.emit("serverEvent", {
      workspaceId: context.workspaceId,
      languageId: context.languageId,
      method,
      params,
    });
  }

  protected workspaceConfiguration(context: ServerContext, params: unknown): unknown[] {
    const parsed = ConfigurationParamsSchema.safeParse(params);
    if (!parsed.success) return [];

    const flatConfig = this.configurationStore.get(context.workspaceId)?.get(context.languageId);
    return parsed.data.items.map((item) => {
      if (!flatConfig || typeof item.section !== "string" || item.section.length === 0) {
        return null;
      }
      return lookupFlattenedConfig(flatConfig, item.section);
    });
  }

  protected storeInitializationOptions(
    workspaceId: string,
    languageId: string,
    initializationOptions: unknown,
  ): void {
    let workspaceConfig = this.configurationStore.get(workspaceId);
    if (!workspaceConfig) {
      workspaceConfig = new Map();
      this.configurationStore.set(workspaceId, workspaceConfig);
    }
    workspaceConfig.set(languageId, flattenInitializationOptions(initializationOptions));
  }

  protected serverContextFor(channel: AgentChannel, serverId: string): ServerContext | null {
    const key = this.serverIdKey(channel, serverId);
    const server = this.serversById.get(key);
    if (server) {
      return { workspaceId: server.workspaceId, languageId: server.languageId };
    }
    const pending = this.pendingSpawnByServerId.get(key);
    return pending && !pending.signal.aborted
      ? { workspaceId: pending.workspaceId, languageId: pending.languageId }
      : null;
  }

  protected dropUriOwnershipForServer(workspaceId: string, presetLanguageId: string): void {
    const workspaceMap = this.uriIndex.get(workspaceId);
    if (!workspaceMap) return;
    for (const [uri, owningPreset] of workspaceMap) {
      if (owningPreset === presetLanguageId) workspaceMap.delete(uri);
    }
    if (workspaceMap.size === 0) this.uriIndex.delete(workspaceId);
  }

  protected trackTimeout(workspaceId: string, languageId: string): void {
    const serverKey = `${workspaceId}\0${languageId}`;
    const spawnedAt = this.serverSpawnedAt.get(serverKey);
    if (spawnedAt !== undefined && Date.now() - spawnedAt < LSP_SERVER_WEDGE_GRACE_MS) {
      return;
    }
    const count = (this.serverTimeoutCount.get(serverKey) ?? 0) + 1;
    if (count >= LSP_CONSECUTIVE_TIMEOUT_LIMIT) {
      this.serverTimeoutCount.delete(serverKey);
      log.warn(
        `${workspaceId}/${languageId} wedged (${LSP_CONSECUTIVE_TIMEOUT_LIMIT} consecutive timeouts) — restarting`,
      );
      const retry = this.status.failed(
        workspaceId,
        languageId,
        `Stopped answering: ${LSP_CONSECUTIVE_TIMEOUT_LIMIT} requests in a row timed out`,
      );
      this.disposeWorkspaceServers(workspaceId, "crashed", {
        languageId,
        reopen: retry,
        updateStatus: false,
      });
    } else {
      this.serverTimeoutCount.set(serverKey, count);
    }
  }

  protected resetTimeoutCount(workspaceId: string, languageId: string): void {
    const serverKey = `${workspaceId}\0${languageId}`;
    this.serverTimeoutCount.delete(serverKey);
  }

  protected emit(event: string, args: unknown): void {
    for (const cb of this.listeners.get(event) ?? []) {
      cb(args);
    }
  }

  protected abstract disposeWorkspaceServers(
    workspaceId: string,
    stop: LspStopReason,
    options?: {
      languageId?: string;
      reopen?: boolean;
      updateStatus?: boolean;
    },
  ): void;
  protected abstract sendServerRequestResponse(
    id: string | number,
    response: { result?: unknown; error?: unknown },
  ): void;
  protected abstract serverIdKey(channel: AgentChannel, serverId: string): string;
  protected abstract subscribeChannel(channel: AgentChannel): void;
}
