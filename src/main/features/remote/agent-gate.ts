import {
  AGENT_CONSENT_MS,
  type AgentSender,
  MAX_AGENT_REQUESTS_PER_MINUTE,
  MAX_DEVICE_AGENT_REQUESTS_PER_MINUTE,
  RpcErrorCode,
  type RpcMethod,
} from "../../../../packages/remote-protocol/src";
import { type RelaySender, RelaySenderSchema } from "../../../shared/chat/relay";
import type { RemoteAgentsPolicy } from "../../../shared/types/app-state";
import { cutText } from "../../../shared/util/cut-text";
import type { CliServices } from "../cli/context";
import {
  type Approval,
  changeOf,
  covers,
  FILE_CONSENT_IDLE_MS,
  type FileConsent,
  type FileGrant,
  forbidden,
  MAX_FILE_GRANTS,
  operationApproval,
} from "./agent-gate-changes";
import { namesNetworkPath } from "./files-paths";
import { RpcFailure } from "./room";

const MINUTE_MS = 60_000;

export const MAX_PENDING_PROMPTS_PER_DEVICE = 3;

export interface AgentRequest {
  readonly device: { readonly id: string; readonly name: string };
  readonly method: RpcMethod;
  readonly params: { readonly workspaceId: string; readonly tabId?: string } & Record<
    string,
    unknown
  > & { readonly from: AgentSender };
  readonly attached?: readonly string[];
  readonly signal?: AbortSignal;
  readonly waits?: boolean;
}

export function lifetimeOf(request: {
  readonly signal?: AbortSignal;
  readonly waits?: boolean;
}): Pick<AgentRequest, "signal" | "waits"> {
  return {
    ...(request.signal ? { signal: request.signal } : {}),
    ...(request.waits ? { waits: true } : {}),
  };
}

export interface AgentGateDeps {
  policy(): RemoteAgentsPolicy;
  now?: () => number;
}

export class AgentGate {
  private readonly recent = new Map<string, number[]>();
  private readonly prompting = new Map<string, number>();
  private readonly allowed = new Set<string>();

  private fileGrants: FileGrant[] = [];

  constructor(private readonly deps: AgentGateDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  checkRead(): void {
    if (this.deps.policy() === "deny") {
      throw forbidden("requests from agents are off there (Settings › Remote)");
    }
  }

  async check(services: CliServices, request: AgentRequest): Promise<string | undefined> {
    const { device, params } = request;
    const { from } = params;
    this.count(
      device.id,
      MAX_DEVICE_AGENT_REQUESTS_PER_MINUTE,
      "too many messages from that device",
    );
    this.count(
      `${device.id}|${from.workspaceId}|${from.tabId}`,
      MAX_AGENT_REQUESTS_PER_MINUTE,
      "too many messages from that agent",
    );
    refuseBeyondAsked(request);
    if (this.deps.policy() === "deny")
      throw forbidden("control by agents is off there (Settings › Remote)");
    const { approval, expectedMode } = await operationApproval(services, request);
    await this.consent(services, request, undefined, approval);
    return expectedMode;
  }

  async checkFile(services: CliServices, request: AgentRequest, scope: FileConsent): Promise<void> {
    const { device, method, params } = request;
    const reading =
      method === "files.read" || (method === "files.list" && params.writeTarget !== true);
    const transferId = params.transferId;
    const network = namesNetworkScope(params, scope);
    const approval = network ? "session" : "policy";
    if (!reading && typeof transferId !== "string") {
      await this.consent(services, request, scope, approval);
      return;
    }
    const key = JSON.stringify([
      device.id,
      params.from.workspaceId,
      params.from.tabId,
      params.workspaceId,
      scope.workspaceRoot,
      reading,
      params.anywhere === true,
      transferId,
    ]);
    this.checkRead();
    const now = this.now();
    this.fileGrants = this.fileGrants.filter((grant) => grant.expiresAt > now);
    const grant = this.fileGrants.find(
      (entry) =>
        entry.key === key &&
        covers(entry, scope.path) &&
        (!network || namesNetworkPath(entry.path)) &&
        (entry.tree || !scope.tree) &&
        (method !== "files.write.begin" || entry.path !== scope.path),
    );
    if (grant) {
      grant.expiresAt = now + FILE_CONSENT_IDLE_MS;
      return;
    }
    const answer = await this.consent(services, request, scope, approval);
    if (answer === "once" && (reading || scope.tree)) {
      if (this.fileGrants.length >= MAX_FILE_GRANTS) this.fileGrants.shift();
      this.fileGrants.push({
        key,
        path: scope.path,
        tree: scope.tree,
        expiresAt: this.now() + FILE_CONSENT_IDLE_MS,
      });
    }
  }

  private async consent(
    services: CliServices,
    request: AgentRequest,
    scope?: FileConsent,
    approval: Approval = "policy",
  ) {
    const { device, params, signal, waits } = request;
    const { from } = params;
    const policy = this.deps.policy();
    if (policy === "deny") throw forbidden("control by agents is off there (Settings › Remote)");
    if (policy === "allow" && approval === "policy") return;
    const eachTime = approval === "once";
    const pair = JSON.stringify([device.id, from.workspaceId, params.workspaceId]);
    if (!eachTime && this.allowed.has(pair)) return;
    const change = await changeOf(services, request, scope, approval);
    const waiting = this.prompting.get(device.id) ?? 0;
    if (waiting >= MAX_PENDING_PROMPTS_PER_DEVICE) {
      throw new RpcFailure(
        RpcErrorCode.Unavailable,
        "the user there has that device's agents' prompts waiting already: try again once they answer",
      );
    }
    signal?.throwIfAborted();
    this.prompting.set(device.id, waiting + 1);
    const { answer } = await services
      .ui(
        "consent.ask",
        {
          fromWorkspaceId: from.workspaceId,
          fromTabId: from.tabId,
          toWorkspaceId: params.workspaceId,
          change,
          ...(waits ? {} : { timeoutMs: AGENT_CONSENT_MS }),
          fromDevice: device.name,
          fromDeviceId: device.id,
          ...(from.name ? { fromName: from.name } : {}),
        },
        waits ? Number.POSITIVE_INFINITY : AGENT_CONSENT_MS + 10_000,
      )
      .catch((error: unknown) => {
        if (error instanceof RpcFailure) throw error;
        throw new RpcFailure(
          RpcErrorCode.Unavailable,
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        const left = (this.prompting.get(device.id) ?? 1) - 1;
        if (left > 0) this.prompting.set(device.id, left);
        else this.prompting.delete(device.id);
      });
    signal?.throwIfAborted();
    if (answer === "once" || (answer === "session" && !eachTime)) {
      this.checkRead();
      if (answer === "session") this.allowed.add(pair);
      return answer;
    }
    throw forbidden(
      answer === "timeout"
        ? "the user there did not answer in time; nothing was done"
        : "the user there did not allow it",
    );
  }

  private count(key: string, max: number, why: string): void {
    const now = this.now();
    const times = (this.recent.get(key) ?? []).filter((at) => now - at < MINUTE_MS);
    if (times.length >= max) {
      this.recent.set(key, times);
      throw new RpcFailure(RpcErrorCode.Unavailable, why);
    }
    times.push(now);
    this.recent.set(key, times);
    for (const [k, list] of this.recent) {
      if (list.every((at) => now - at >= MINUTE_MS)) this.recent.delete(k);
    }
  }
}

function namesNetworkScope(params: AgentRequest["params"], scope: FileConsent): boolean {
  if (params.anywhere !== true) return false;
  return (
    namesNetworkPath(scope.path) ||
    (typeof params.path === "string" && namesNetworkPath(params.path))
  );
}

function refuseBeyondAsked({ method, params }: AgentRequest): void {
  const changed =
    method === "chat.answer" &&
    (params.updatedInput !== undefined ||
      params.planMode !== undefined ||
      (Array.isArray(params.always) && params.always.length > 0));
  if (changed || (method === "terminal.answer" && params.decision === "allowAlways")) {
    throw forbidden("an agent may answer a request only as it was asked, and only once");
  }
}

export function relaySenderOf(
  from: AgentSender,
  device: { id: string; name: string },
): RelaySender {
  const sender = RelaySenderSchema.safeParse({
    kind: from.kind,
    ...(from.agent === "claude" || from.agent === "codex" ? { agent: from.agent } : {}),
    ...(from.name ? { name: cutText(from.name, 200) } : {}),
    workspaceId: from.workspaceId,
    tabId: from.tabId,
    device: { id: device.id, name: cutText(device.name, 200) },
    ...(typeof from.waits === "boolean" ? { waits: from.waits } : {}),
  });
  if (!sender.success) throw new RpcFailure(RpcErrorCode.InvalidParams, "invalid agent sender");
  return sender.data;
}
