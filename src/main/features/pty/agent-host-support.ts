import type { TextDecoder } from "node:util";
import { createLogger } from "../../../shared/log/main";
import type { AgentChannel } from "../../infra/agent/channel";
import type { HookInfo } from "../workspace/manager";

export const log = createLogger("agent-host");

export const KILL_EXIT_WAIT_MS = 3_000;

export type EventCallback = (args: unknown) => void;

export interface AgentSpawnResult {
  pid: number;
  attached?: boolean;
  followsCursor?: boolean;
}

export interface AgentPtySession {
  workspaceId: string;
  tabId: string;
  decoder: TextDecoder;
}

export interface WorkspaceSubscription {
  channel: AgentChannel;
  disposers: Array<() => void>;
}

export interface AgentPtyWorkspaceManager {
  getAgentChannel(workspaceId: string): Promise<AgentChannel>;
  tryGetAgentChannel(workspaceId: string): Promise<AgentChannel | null>;
  getSpawnHookInfo?(workspaceId: string, channel: AgentChannel): Promise<HookInfo | null>;
  onProviderReady?(listener: (workspaceId: string) => void): () => void;
}

export interface AgentPtyHostOptions {
  readonly knownTerminalTabs?: (workspaceId: string) => ReadonlySet<string>;
}

export function sessionKey(workspaceId: string, tabId: string): string {
  return `${workspaceId}:${tabId}`;
}

export function workspaceTabFromArgs(
  args: unknown,
  method: string,
): { workspaceId: string; tabId: string } {
  const record = asRecord(args);
  if (typeof record?.workspaceId !== "string" || typeof record.tabId !== "string") {
    throw new Error(`pty.${method} params must include workspaceId and tabId`);
  }
  return { workspaceId: record.workspaceId, tabId: record.tabId };
}

export function ackParamsFromArgs(
  args: unknown,
  workspaceId: string,
  tabId: string,
): { workspaceId: string; tabId: string; bytesConsumed: number } {
  const record = asRecord(args);
  if (typeof record?.bytesConsumed !== "number") {
    throw new Error("pty.ack params must include bytesConsumed");
  }
  return { workspaceId, tabId, bytesConsumed: record.bytesConsumed };
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export interface ReplayPart {
  replay: true;
  replaySize?: { cols: number; rows: number };
  replayEnd?: true;
}

export interface AgentDataPayload {
  workspaceId: string;
  tabId: string;
  chunk: string;
  replay?: ReplayPart;
}

function replayPartOf({ cols, rows, replayEnd }: Record<string, unknown>): ReplayPart {
  return {
    replay: true,
    ...(typeof cols === "number" && typeof rows === "number" ? { replaySize: { cols, rows } } : {}),
    ...(replayEnd === true ? { replayEnd } : {}),
  };
}

export function parseAgentDataPayload(payload: unknown): AgentDataPayload | null {
  const record = asRecord(payload);
  if (
    typeof record?.workspaceId !== "string" ||
    typeof record.tabId !== "string" ||
    typeof record.chunk !== "string"
  ) {
    return null;
  }
  return {
    workspaceId: record.workspaceId,
    tabId: record.tabId,
    chunk: record.chunk,
    ...(record.replay === true ? { replay: replayPartOf(record) } : {}),
  };
}

export function parseAgentExitPayload(
  payload: unknown,
): { workspaceId: string; tabId: string; code: number | null } | null {
  const record = asRecord(payload);
  if (typeof record?.workspaceId !== "string" || typeof record.tabId !== "string") {
    return null;
  }
  const code = typeof record.code === "number" ? record.code : null;
  return { workspaceId: record.workspaceId, tabId: record.tabId, code };
}
