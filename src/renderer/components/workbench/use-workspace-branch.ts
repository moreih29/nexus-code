import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { type GitFacts, gitFactsOf } from "../../../shared/git/facts";
import { useGitSession } from "../../state/stores/git/index";
import { branchLabel } from "./branch-label";

export function useWorkspaceBranch(
  workspaceId: string,
  read?: GitFacts,
  fallback?: string,
): string | null {
  const { t } = useTranslation();
  const session = useGitSession(workspaceId);
  const status = session?.status;
  const kept = useMemo(() => (status ? gitFactsOf(status) : undefined), [status]);
  const branch =
    session?.branchInfo?.current ?? status?.branch?.current ?? read?.branch ?? fallback ?? null;
  return branchLabel(t, { branch, uncommitted: (kept ?? read)?.uncommitted }) || null;
}
