import type { GitStatus } from "./types";

export interface GitFacts {
  readonly branch: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly uncommitted: number;
}

export const GIT_FACTS_REFRESH_MS = 20_000;

export function gitFactsOf(status: GitStatus): GitFacts {
  const changed = new Set<string>();
  for (const entry of [...status.merge, ...status.staged, ...status.working, ...status.untracked]) {
    changed.add(entry.relPath);
  }
  return {
    branch: status.branch && !status.branch.isUnborn ? status.branch.current : null,
    ahead: status.branch?.ahead ?? 0,
    behind: status.branch?.behind ?? 0,
    uncommitted: changed.size,
  };
}
