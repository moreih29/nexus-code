import { GIT_FACTS_REFRESH_MS, type GitFacts, gitFactsOf } from "../../../shared/git/facts";
import type { GitStatus } from "../../../shared/git/types";
import type { WorkspaceMeta } from "../../../shared/types/workspace";

interface Kept {
  facts: GitFacts | null;
  at: number;
  asking: boolean;
}

export class TaskGit {
  private readonly kept = new Map<string, Kept>();

  constructor(
    private readonly status: (workspaceId: string) => Promise<GitStatus | null>,
    private readonly now: () => number = Date.now,
  ) {}

  facts = (workspace: WorkspaceMeta): GitFacts | undefined => {
    const kept = this.kept.get(workspace.id);
    if (!kept || (!kept.asking && this.now() - kept.at >= GIT_FACTS_REFRESH_MS))
      this.refresh(workspace.id);
    return kept?.facts ?? undefined;
  };

  forget(workspaceId: string): void {
    this.kept.delete(workspaceId);
  }

  private refresh(workspaceId: string): void {
    const kept = this.kept.get(workspaceId) ?? { facts: null, at: 0, asking: false };
    kept.asking = true;
    this.kept.set(workspaceId, kept);
    void this.status(workspaceId)
      .then((status) => (status ? gitFactsOf(status) : null))
      .catch(() => kept.facts)
      .then((facts) => {
        kept.facts = facts;
        kept.at = this.now();
        kept.asking = false;
      });
  }
}
