import type { TFunction } from "i18next";
import type { GitFacts } from "../../../shared/git/facts";

export function branchLabel(t: TFunction, git: Partial<GitFacts> | null | undefined): string {
  const changes = git?.uncommitted ? t("sidebar.changes", { count: git.uncommitted }) : null;
  return [git?.branch, changes].filter(Boolean).join(" · ");
}
