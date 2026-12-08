import {
  AgentGitBranchCreateParamsSchema,
  AgentGitBranchDeleteParamsSchema,
  AgentGitBranchDeleteRemoteParamsSchema,
  AgentGitBranchDeleteResultSchema,
  AgentGitBranchFastForwardParamsSchema,
  AgentGitBranchFastForwardResultSchema,
  AgentGitBranchRenameParamsSchema,
  AgentGitBranchSetUpstreamParamsSchema,
  AgentGitConflictMarkResolvedParamsSchema,
  AgentGitConflictMarkResolvedResultSchema,
  AgentGitPullParamsSchema,
  AgentGitPullResultSchema,
  AgentGitPushParamsSchema,
  AgentGitPushResultSchema,
  AgentGitWorkflowAbortParamsSchema,
  AgentGitWorkflowCherryPickParamsSchema,
  AgentGitWorkflowCherryPickResultSchema,
  AgentGitWorkflowContinueParamsSchema,
  AgentGitWorkflowContinueResultSchema,
  AgentGitWorkflowMergeParamsSchema,
  AgentGitWorkflowMergeResultSchema,
  AgentGitWorkflowRebaseParamsSchema,
  AgentGitWorkflowRebaseResultSchema,
  GIT_BRANCH_CREATE_METHOD,
  GIT_BRANCH_DELETE_METHOD,
  GIT_BRANCH_DELETE_REMOTE_METHOD,
  GIT_BRANCH_FAST_FORWARD_METHOD,
  GIT_BRANCH_RENAME_METHOD,
  GIT_BRANCH_SET_UPSTREAM_METHOD,
  GIT_CONFLICT_MARK_RESOLVED_METHOD,
  GIT_PULL_METHOD,
  GIT_PUSH_METHOD,
  GIT_WORKFLOW_ABORT_METHOD,
  GIT_WORKFLOW_CHERRY_PICK_METHOD,
  GIT_WORKFLOW_CONTINUE_METHOD,
  GIT_WORKFLOW_MERGE_METHOD,
  GIT_WORKFLOW_REBASE_METHOD,
} from "../../../../../shared/git/protocol-stash";
import type {
  GitCherryPickResult,
  GitContinueOpResult,
  GitFastForwardResult,
  GitMarkResolvedResult,
  GitMergeResult,
  GitRebaseResult,
  PullResult,
  PushResult,
} from "../../../../../shared/git/types";
import { parseAgentResult } from "../../../fs/bridge/agent-provider";
import { GitError } from "../../domain/error";
import type {
  GitBranchCreateOptions,
  GitBranchDeleteOptions,
  GitBranchDeleteRemoteOptions,
  GitBranchFastForwardOptions,
  GitBranchRenameOptions,
  GitBranchSetUpstreamOptions,
  GitConflictMarkResolvedOptions,
  GitExecutor,
  GitPullOptions,
  GitPushOptions,
  GitWorkflowAbortOptions,
  GitWorkflowCherryPickOptions,
  GitWorkflowContinueOptions,
  GitWorkflowMergeOptions,
  GitWorkflowRebaseOptions,
} from "../types";
import { throwIfAborted } from "./queue";
import { AgentGitExecutorReads } from "./reads";
import { callGit, INTERACTIVE_CALL_OPTIONS } from "./support";

export type { AgentGitExecutorOptions, GitMetadataResult } from "./support";

export class AgentGitExecutor extends AgentGitExecutorReads implements GitExecutor {
  async workflowMerge(options: GitWorkflowMergeOptions): Promise<GitMergeResult> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_WORKFLOW_MERGE_METHOD,
      AgentGitWorkflowMergeParamsSchema.parse({
        cwd: options.cwd,
        branch: options.branch,
        mode: options.mode,
      }),
    );
    throwIfAborted(options.signal);
    return parseAgentResult(AgentGitWorkflowMergeResultSchema, result);
  }

  async workflowRebase(options: GitWorkflowRebaseOptions): Promise<GitRebaseResult> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_WORKFLOW_REBASE_METHOD,
      AgentGitWorkflowRebaseParamsSchema.parse({ cwd: options.cwd, onto: options.onto }),
    );
    throwIfAborted(options.signal);
    return parseAgentResult(AgentGitWorkflowRebaseResultSchema, result);
  }

  async workflowCherryPick(options: GitWorkflowCherryPickOptions): Promise<GitCherryPickResult> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_WORKFLOW_CHERRY_PICK_METHOD,
      AgentGitWorkflowCherryPickParamsSchema.parse({ cwd: options.cwd, sha: options.sha }),
    );
    throwIfAborted(options.signal);
    return parseAgentResult(AgentGitWorkflowCherryPickResultSchema, result);
  }

  async workflowAbort(options: GitWorkflowAbortOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_WORKFLOW_ABORT_METHOD,
      AgentGitWorkflowAbortParamsSchema.parse({ cwd: options.cwd }),
    );
    throwIfAborted(options.signal);
  }

  async workflowContinue(options: GitWorkflowContinueOptions): Promise<GitContinueOpResult> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_WORKFLOW_CONTINUE_METHOD,
      AgentGitWorkflowContinueParamsSchema.parse({ cwd: options.cwd }),
    );
    throwIfAborted(options.signal);
    return parseAgentResult(AgentGitWorkflowContinueResultSchema, result);
  }

  async conflictMarkResolved(
    options: GitConflictMarkResolvedOptions,
  ): Promise<GitMarkResolvedResult> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_CONFLICT_MARK_RESOLVED_METHOD,
      AgentGitConflictMarkResolvedParamsSchema.parse({
        cwd: options.cwd,
        relPaths: [...options.relPaths],
      }),
    );
    throwIfAborted(options.signal);
    return parseAgentResult(AgentGitConflictMarkResolvedResultSchema, result);
  }

  async branchCreate(options: GitBranchCreateOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_BRANCH_CREATE_METHOD,
      AgentGitBranchCreateParamsSchema.parse({
        cwd: options.cwd,
        name: options.name,
        checkout: options.checkout,
        startRef: options.startRef,
      }),
    );
    throwIfAborted(options.signal);
  }

  async branchDelete(options: GitBranchDeleteOptions): Promise<void> {
    throwIfAborted(options.signal);
    const result = await callGit(
      this.provider(),
      GIT_BRANCH_DELETE_METHOD,
      AgentGitBranchDeleteParamsSchema.parse({
        cwd: options.cwd,
        name: options.name,
        force: options.force,
      }),
    );
    throwIfAborted(options.signal);
    const parsed = parseAgentResult(AgentGitBranchDeleteResultSchema, result);
    if (parsed.errorKind) {
      throw new GitError(
        parsed.errorKind,
        parsed.errorMessage ?? `git branch --delete ${options.name} failed`,
        { argv: ["branch", "--delete", options.name], hint: parsed.errorHint },
      );
    }
  }

  async branchDeleteRemote(options: GitBranchDeleteRemoteOptions): Promise<void> {
    await this.withInteractiveRun(options.signal, (provider, runId) =>
      callGit(
        provider,
        GIT_BRANCH_DELETE_REMOTE_METHOD,
        AgentGitBranchDeleteRemoteParamsSchema.parse({
          cwd: options.cwd,
          remote: options.remote,
          name: options.name,
          runId,
        }),
        INTERACTIVE_CALL_OPTIONS,
      ),
    );
  }

  async branchRename(options: GitBranchRenameOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_BRANCH_RENAME_METHOD,
      AgentGitBranchRenameParamsSchema.parse({
        cwd: options.cwd,
        from: options.from,
        to: options.to,
      }),
    );
    throwIfAborted(options.signal);
  }

  async branchSetUpstream(options: GitBranchSetUpstreamOptions): Promise<void> {
    throwIfAborted(options.signal);
    await callGit(
      this.provider(),
      GIT_BRANCH_SET_UPSTREAM_METHOD,
      AgentGitBranchSetUpstreamParamsSchema.parse({
        cwd: options.cwd,
        branch: options.branch,
        upstream: options.upstream,
      }),
    );
    throwIfAborted(options.signal);
  }

  async branchFastForward(options: GitBranchFastForwardOptions): Promise<GitFastForwardResult> {
    const result = await this.withInteractiveRun(options.signal, (provider, runId) =>
      callGit(
        provider,
        GIT_BRANCH_FAST_FORWARD_METHOD,
        AgentGitBranchFastForwardParamsSchema.parse({
          cwd: options.cwd,
          branch: options.branch,
          remote: options.remote,
          remoteRef: options.remoteRef,
          runId,
        }),
        INTERACTIVE_CALL_OPTIONS,
      ),
    );
    const parsed = parseAgentResult(AgentGitBranchFastForwardResultSchema, result);
    return {
      advanced: parsed.advanced,
      fromSha: parsed.fromSha,
      toSha: parsed.toSha,
    };
  }

  async pull(options: GitPullOptions): Promise<PullResult> {
    const result = await this.withInteractiveRun(options.signal, (provider, runId) =>
      callGit(
        provider,
        GIT_PULL_METHOD,
        AgentGitPullParamsSchema.parse({
          cwd: options.cwd,
          args: options.args ? [...options.args] : undefined,
          runId,
        }),
        INTERACTIVE_CALL_OPTIONS,
      ),
    );
    return parseAgentResult(AgentGitPullResultSchema, result);
  }

  async push(options: GitPushOptions): Promise<PushResult> {
    const result = await this.withInteractiveRun(options.signal, (provider, runId) =>
      callGit(
        provider,
        GIT_PUSH_METHOD,
        AgentGitPushParamsSchema.parse({
          cwd: options.cwd,
          force: options.force,
          publish: options.publish,
          args: options.args ? [...options.args] : undefined,
          runId,
        }),
        INTERACTIVE_CALL_OPTIONS,
      ),
    );
    return parseAgentResult(AgentGitPushResultSchema, result);
  }
}
