import i18next from "i18next";
import type { GitStatus, GitStatusEntry } from "../../../../../shared/git/types";
import type { GitExpandedGroupKey } from "../../../../../shared/git/types-operations";

export interface GitGroupDescriptor {
  key: GitExpandedGroupKey;
  label: string;
  entries: GitStatusEntry[];
}

const GIT_GROUP_KEYS: readonly GitExpandedGroupKey[] = ["merge", "staged", "working", "untracked"];

function getGitGroupLabel(key: GitExpandedGroupKey): string {
  const t = i18next.t.bind(i18next);
  switch (key) {
    case "merge":
      return t("files:git.statusGroups.merge");
    case "staged":
      return t("files:git.statusGroups.staged");
    case "working":
      return t("files:git.statusGroups.working");
    case "untracked":
      return t("files:git.statusGroups.untracked");
  }
}

export function buildGitGroups(status: GitStatus | null | undefined): GitGroupDescriptor[] {
  if (!status) return [];
  return GIT_GROUP_KEYS.map((key) => ({
    key,
    label: getGitGroupLabel(key),
    entries: status[key],
  })).filter((group) => group.entries.length > 0);
}

export function getGitStatusCode(groupKey: GitExpandedGroupKey, entry: GitStatusEntry): string {
  if (groupKey === "merge") return "!";
  if (groupKey === "untracked") return "?";
  const code = groupKey === "staged" ? entry.xy[0] : entry.xy[1];
  return code && code !== "." ? code : "M";
}

export function collectGitEntryPaths(entries: readonly GitStatusEntry[]): string[] {
  return Array.from(new Set(entries.map((entry) => entry.relPath)));
}

export function formatGitEntryPath(entry: GitStatusEntry): string {
  return entry.oldRelPath ? `${entry.oldRelPath} → ${entry.relPath}` : entry.relPath;
}
