import {
  type AgentGitBlobParams,
  AgentGitBlobParamsSchema,
  type AgentGitDiffParams,
  AgentGitDiffParamsSchema,
  type AgentGitLogParams,
  AgentGitLogParamsSchema,
  type AgentGitRunResult,
  type AgentGitStatusParams,
  AgentGitStatusParamsSchema,
} from "../../../../../shared/git/protocol";
import type { GitOperationState } from "../../../../../shared/git/types";
import type { DiffSpec } from "../../../../../shared/git/types-operations";
import type { AgentCallOptions } from "../../../../infra/agent/channel";
import type { AgentBackedProvider } from "../../../fs/bridge/provider";
import { gitErrorFromAgentError } from "../../domain/error";
import type { GitHelpersIpcManager } from "../../domain/helpers/ipc";
import type { GitBlobOptions, GitDiffOptions, GitLogOptions, GitStatusOptions } from "../types";

export type ProviderSource = AgentBackedProvider | (() => AgentBackedProvider);

export const INTERACTIVE_CALL_OPTIONS = { timeoutMs: 10 * 60_000 } as const;

export interface AgentGitExecutorOptions {
  readonly askpassManager?: GitHelpersIpcManager;
  readonly workspaceId?: string;
}

export interface GitMetadataResult {
  readonly operationState: GitOperationState;
  readonly lastFetchedAt: number | null;
}

export async function callGit(
  provider: AgentBackedProvider,
  method: string,
  params?: unknown,
  options?: AgentCallOptions,
): Promise<unknown> {
  try {
    return options
      ? await provider.callAgentMethod(method, params, options)
      : await provider.callAgentMethod(method, params);
  } catch (error) {
    throw gitErrorFromAgentError(error) ?? error;
  }
}

export function isAgentGitFailure(result: AgentGitRunResult): boolean {
  return result.code !== 0 || result.errorKind !== undefined;
}

export function normalizeEnv(
  env: NodeJS.ProcessEnv | undefined,
): Record<string, string> | undefined {
  if (!env) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function statusParams(options: GitStatusOptions): AgentGitStatusParams {
  const params: AgentGitStatusParams = { cwd: options.cwd };
  if (options.untracked !== undefined) params.untracked = options.untracked;
  if (options.renames !== undefined) params.renames = options.renames;
  if (options.ignored !== undefined) params.ignored = options.ignored;
  return AgentGitStatusParamsSchema.parse(params);
}

export function logParams(options: GitLogOptions, streamId: string): AgentGitLogParams {
  const params: AgentGitLogParams = { cwd: options.cwd, streamId };
  if (options.scope !== undefined) params.scope = options.scope;
  if (options.ref !== undefined) params.ref = options.ref;
  if (options.grep !== undefined) params.grep = options.grep;
  if (options.skip !== undefined) params.skip = options.skip;
  if (options.limit !== undefined) params.limit = options.limit;
  if (options.afterSha !== undefined) params.afterSha = options.afterSha;
  if (options.paths !== undefined) params.paths = [...options.paths];
  if (options.source !== undefined) params.source = options.source;
  return AgentGitLogParamsSchema.parse(params);
}

export function diffParams(options: GitDiffOptions, streamId: string): AgentGitDiffParams {
  const params: AgentGitDiffParams = { cwd: options.cwd, streamId };
  const range = diffRange(options.spec);
  if (range.from !== undefined) params.from = range.from;
  if (range.to !== undefined) params.to = range.to;
  if (options.spec.kind === "index-vs-head") params.cached = true;
  const paths = diffPaths(options.spec);
  if (paths.length > 0) params.paths = paths;
  if (options.context !== undefined) params.context = options.context;
  if (options.unified !== undefined) params.unified = options.unified;
  if (options.maxChunkBytes !== undefined) params.maxChunkBytes = options.maxChunkBytes;
  if (options.maxBytes !== undefined) params.maxBytes = options.maxBytes;
  return AgentGitDiffParamsSchema.parse(params);
}

function diffRange(spec: DiffSpec): { readonly from?: string; readonly to?: string } {
  if (spec.kind === "wt-vs-head") return { from: "HEAD" };
  if (spec.kind === "ref-vs-ref") return { from: spec.leftRef, to: spec.rightRef };
  return {};
}

function diffPaths(spec: DiffSpec): string[] {
  const paths = new Set<string>();
  if (spec.oldRelPath) paths.add(spec.oldRelPath);
  if (spec.relPath) paths.add(spec.relPath);
  return Array.from(paths);
}

export function blobParams(options: GitBlobOptions, streamId: string): AgentGitBlobParams {
  const params: AgentGitBlobParams = {
    cwd: options.cwd,
    streamId,
    ref: options.ref,
    relPath: options.relPath,
  };
  if (options.maxBytes !== undefined) params.maxBytes = options.maxBytes;
  if (options.maxChunkBytes !== undefined) params.maxChunkBytes = options.maxChunkBytes;
  return AgentGitBlobParamsSchema.parse(params);
}

export function toPlainUint8Array(buffer: Buffer): Uint8Array {
  const out = new Uint8Array(buffer.byteLength);
  out.set(buffer);
  return out;
}
