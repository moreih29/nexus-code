import { ApplyWorkspaceEditParamsSchema, type LspServerEventMethod } from "../../../shared/lsp";
import type { AgentChannel } from "../../infra/agent/channel";
import { AgentLspHostServers } from "./agent-host-servers";
import {
  LogMessageParamsSchema,
  log,
  MESSAGE_LOG_LEVELS,
  SERVER_EVENT_METHODS,
  type ServerContext,
  STOP_REASON_TEXT,
} from "./agent-host-support";
import {
  firstShowMessageAction,
  parseAgentMessagePayload,
  parseAgentServerRequestPayload,
  parseServerAssignedPayload,
  parseServerExitedPayload,
  parseWorkDoneProgressCreateParams,
  serverExitError,
} from "./payloads";
import { parsePublishDiagnostics } from "./result-normalizers";
import { asRecord } from "./utils";

export abstract class AgentLspHostChannel extends AgentLspHostServers {
  protected subscribeChannel(channel: AgentChannel): void {
    if (this.channelDisposers.has(channel)) return;

    const offMessage = channel.on("lsp.message", (payload) => {
      this.handleAgentMessage(channel, payload);
    });
    const offServerRequest = channel.on("lsp.serverRequest", (payload) => {
      this.handleAgentServerRequest(channel, payload);
    });
    const offServerAssigned = channel.on("lsp.serverAssigned", (payload) => {
      this.handleServerAssigned(channel, payload);
    });
    const offServerExited = channel.on("lsp.serverExited", (payload) => {
      this.handleServerExited(channel, payload);
    });
    const offLifecycle = channel.onLifecycle((event) => {
      if (event.type === "exit" || event.type === "failure" || event.type === "disposed") {
        this.disposeChannelServers(channel, "agent exited");
        this.unsubscribeChannel(channel);
      } else if (event.type === "held-then-expired") {
        this.disposeChannelServers(channel, "agent replaced");
      } else if (event.type === "reconnecting" && !event.hadEpoch) {
        this.disposeChannelServers(channel, "agent restarted");
      }
    });
    this.channelDisposers.set(channel, [
      offMessage,
      offServerRequest,
      offServerAssigned,
      offServerExited,
      offLifecycle,
    ]);
  }

  protected unsubscribeChannel(channel: AgentChannel): void {
    const disposers = this.channelDisposers.get(channel);
    if (!disposers) return;
    this.channelDisposers.delete(channel);
    for (const dispose of disposers) dispose();
  }

  protected serverIdKey(channel: AgentChannel, serverId: string): string {
    let channelKey = this.channelKeys.get(channel);
    if (channelKey === undefined) {
      channelKey = this.nextChannelKey++;
      this.channelKeys.set(channel, channelKey);
    }
    return `${channelKey}\0${serverId}`;
  }

  protected handleServerAssigned(channel: AgentChannel, payload: unknown): void {
    const parsed = parseServerAssignedPayload(payload);
    if (!parsed?.correlationId) return;

    const pending = this.pendingSpawnByCorrelation.get(parsed.correlationId);
    if (!pending || pending.channel !== channel || pending.signal.aborted) return;
    this.pendingSpawnByServerId.set(this.serverIdKey(channel, parsed.serverId), pending);
  }

  protected handleServerExited(channel: AgentChannel, payload: unknown): void {
    const parsed = parseServerExitedPayload(payload);
    if (!parsed) return;

    const key = this.serverIdKey(channel, parsed.serverId);
    const server = this.serversById.get(key);
    if (server) {
      this.diagnosticsDebouncer.clearForServer(server.workspaceId, server.languageId);

      server.disposePending(serverExitError(parsed));
      this.serversById.delete(key);
      const servers = this.workspaceServers.get(server.workspaceId);
      if (servers?.get(server.languageId) === server) servers.delete(server.languageId);
      if (servers?.size === 0) {
        this.workspaceServers.delete(server.workspaceId);
        this.workspaceLastActivity.delete(server.workspaceId);
      }
      this.dropUriOwnershipForServer(server.workspaceId, server.languageId);

      const serverKey = `${server.workspaceId}\0${server.languageId}`;
      this.serverTimeoutCount.delete(serverKey);
      this.serverSpawnedAt.delete(serverKey);

      if (parsed.stderrTail.trim()) {
        this.status.log(server.workspaceId, server.languageId, "stderr", parsed.stderrTail);
      }
      let reopen = false;
      if (parsed.shutdown) {
        this.status.stopped(server.workspaceId, server.languageId, "idle", STOP_REASON_TEXT.idle);
      } else {
        const how = parsed.reason ? `: ${parsed.reason}` : "";
        reopen = this.status.failed(
          server.workspaceId,
          server.languageId,
          `Exited unexpectedly${how}`,
        );
      }

      this.emit("workspaceLspReset", {
        workspaceId: server.workspaceId,
        languageId: server.languageId,
        reason: parsed.reason || "server exited",
        ...(reopen ? { reopen: true } : {}),
      });
    } else {
      const pending = this.pendingSpawnByServerId.get(key);
      if (pending && !pending.signal.aborted && parsed.stderrTail.trim()) {
        this.status.log(pending.workspaceId, pending.languageId, "stderr", parsed.stderrTail);
      }
    }

    for (const [id, pending] of this.pendingServerRequests) {
      if (pending.channel === channel && pending.serverId === parsed.serverId) {
        this.pendingServerRequests.delete(id);
      }
    }
    this.pendingSpawnByServerId.delete(key);
  }

  protected disposeChannelServers(channel: AgentChannel, reason: string): void {
    for (const server of Array.from(this.serversById.values())) {
      if (server.channel !== channel) continue;
      this.diagnosticsDebouncer.clearForServer(server.workspaceId, server.languageId);
      server.disposePending(new Error(`LSP server lost: ${reason}`));
      this.serversById.delete(this.serverIdKey(server.channel, server.serverId));
      const servers = this.workspaceServers.get(server.workspaceId);
      if (servers?.get(server.languageId) === server) servers.delete(server.languageId);
      if (servers?.size === 0) {
        this.workspaceServers.delete(server.workspaceId);
        this.workspaceLastActivity.delete(server.workspaceId);
      }
      this.dropUriOwnershipForServer(server.workspaceId, server.languageId);
      const serverKey = `${server.workspaceId}\0${server.languageId}`;
      this.serverTimeoutCount.delete(serverKey);
      this.serverSpawnedAt.delete(serverKey);
      this.status.stopped(server.workspaceId, server.languageId, "agent", reason);
      this.emit("workspaceLspReset", {
        workspaceId: server.workspaceId,
        languageId: server.languageId,
        reason,
      });
    }
    for (const [id, pending] of this.pendingServerRequests) {
      if (pending.channel === channel) this.pendingServerRequests.delete(id);
    }
  }

  protected handleAgentMessage(channel: AgentChannel, payload: unknown): void {
    const parsed = parseAgentMessagePayload(payload);
    if (!parsed) return;

    const server = this.serversById.get(this.serverIdKey(channel, parsed.serverId));
    if (server) {
      if (!server.handleMessage(parsed.message)) {
        this.handleServerNotification(
          { workspaceId: server.workspaceId, languageId: server.languageId },
          parsed.message,
        );
      }
      return;
    }

    const context = this.serverContextFor(channel, parsed.serverId);
    if (!context) return;
    this.handleServerNotification(context, parsed.message);
  }

  protected handleAgentServerRequest(channel: AgentChannel, payload: unknown): void {
    const parsed = parseAgentServerRequestPayload(payload);
    if (!parsed) return;

    const context = this.serverContextFor(channel, parsed.serverId);
    if (!context) {
      void this.respondAgentServerRequest(channel, parsed.serverId, parsed.agentRequestId, {
        error: { code: -32603, message: "LSP server is not registered" },
      });
      return;
    }

    switch (parsed.method) {
      case "workspace/applyEdit":
        this.emitApplyEditRequest(channel, context, parsed);
        return;
      case "workspace/configuration":
        void this.respondAgentServerRequest(channel, parsed.serverId, parsed.agentRequestId, {
          result: this.workspaceConfiguration(context, parsed.params),
        });
        return;
      case "client/registerCapability":
        void this.respondAgentServerRequest(channel, parsed.serverId, parsed.agentRequestId, {
          result: null,
        });
        return;
      case "window/showMessageRequest":
        this.emitServerEvent(context, "window/showMessageRequest", parsed.params);
        void this.respondAgentServerRequest(channel, parsed.serverId, parsed.agentRequestId, {
          result: firstShowMessageAction(parsed.params),
        });
        return;
      case "window/workDoneProgress/create":
        this.emitServerEvent(
          context,
          "window/workDoneProgress/create",
          parseWorkDoneProgressCreateParams(parsed.params),
        );
        void this.respondAgentServerRequest(channel, parsed.serverId, parsed.agentRequestId, {
          result: null,
        });
        return;
      default:
        void this.respondAgentServerRequest(channel, parsed.serverId, parsed.agentRequestId, {
          error: { code: -32601, message: `unsupported server request: ${parsed.method}` },
        });
    }
  }

  protected emitApplyEditRequest(
    channel: AgentChannel,
    context: ServerContext,
    request: { serverId: string; agentRequestId: string; method: string; params: unknown },
  ): void {
    const parsed = ApplyWorkspaceEditParamsSchema.safeParse(request.params);
    if (!parsed.success) {
      void this.respondAgentServerRequest(channel, request.serverId, request.agentRequestId, {
        result: { applied: false, failureReason: "Invalid workspace/applyEdit params" },
      });
      return;
    }

    const id = `agent-apply-edit-${this.nextServerRequestId++}`;
    this.pendingServerRequests.set(id, {
      channel,
      serverId: request.serverId,
      agentRequestId: request.agentRequestId,
    });
    this.emit("serverRequest", {
      id,
      workspaceId: context.workspaceId,
      method: request.method,
      params: parsed.data,
    });
  }

  protected sendServerRequestResponse(
    id: string | number,
    response: { result?: unknown; error?: unknown },
  ): void {
    const pending = this.pendingServerRequests.get(String(id));
    if (!pending || this.disposed) return;
    this.pendingServerRequests.delete(String(id));
    void this.respondAgentServerRequest(
      pending.channel,
      pending.serverId,
      pending.agentRequestId,
      response,
    );
  }

  protected async respondAgentServerRequest(
    channel: AgentChannel,
    serverId: string,
    agentRequestId: string,
    response: { result?: unknown; error?: unknown },
  ): Promise<void> {
    try {
      await channel.call("lsp.respondServerRequest", {
        serverId,
        agentRequestId,
        ...response,
      });
    } catch (error) {
      log.warn(`failed to respond to server request: ${(error as Error).message}`);
    }
  }

  protected handleServerNotification(context: ServerContext, message: unknown): void {
    const msg = asRecord(message);
    if (!msg || typeof msg.method !== "string" || "id" in msg) return;

    if (msg.method === "textDocument/publishDiagnostics") {
      const parsed = parsePublishDiagnostics(msg.params);
      if (parsed) {
        this.diagnosticsDebouncer.schedule({
          workspaceId: context.workspaceId,
          languageId: context.languageId,
          uri: parsed.uri,
          diagnostics: parsed.diagnostics,
        });
      }
      return;
    }

    if (msg.method === "window/logMessage" || msg.method === "window/showMessage") {
      const parsed = LogMessageParamsSchema.safeParse(msg.params);
      if (parsed.success) {
        const level = MESSAGE_LOG_LEVELS[parsed.data.type] ?? "log";
        this.status.log(context.workspaceId, context.languageId, level, parsed.data.message);
      }
    }

    if (SERVER_EVENT_METHODS.has(msg.method)) {
      this.emitServerEvent(context, msg.method as LspServerEventMethod, msg.params);
    }
  }
}
