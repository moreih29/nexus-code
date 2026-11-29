import i18next from "i18next";
import type { BranchList } from "../../../../../shared/git/types";
import type { PaletteItem, PaletteSource } from "../../../ui/palette/types";

export type BranchTargetOperation = "merge" | "rebase";

export interface BranchTargetPickItem extends PaletteItem {
  kind: "local" | "remote";
  ref: string;
}

export interface CreateBranchTargetPickerSourceInput {
  workspaceId: string;
  currentBranch?: string | null;
  title?: string;
  placeholder?: string;
  listBranches: (workspaceId: string, signal?: AbortSignal) => Promise<BranchList | undefined>;
  acceptTarget: (ref: string, item: BranchTargetPickItem) => void;
}

const TEXT = {
  merge: {
    title: "files:git.mergePicker.title",
    titleWithBranch: "files:git.mergePicker.titleWithBranch",
    placeholder: "files:git.mergePicker.placeholder",
    loadingBranches: "files:git.mergePicker.loadingBranches",
    noMatchingBranches: "files:git.mergePicker.noMatchingBranches",
    descriptionLocal: "files:git.mergePicker.descriptionLocal",
    descriptionRemote: "files:git.mergePicker.descriptionRemote",
  },
  rebase: {
    title: "files:git.rebasePicker.title",
    titleWithBranch: "files:git.rebasePicker.titleWithBranch",
    placeholder: "files:git.rebasePicker.placeholder",
    loadingBranches: "files:git.rebasePicker.loadingBranches",
    noMatchingBranches: "files:git.rebasePicker.noMatchingBranches",
    descriptionLocal: "files:git.rebasePicker.descriptionLocal",
    descriptionRemote: "files:git.rebasePicker.descriptionRemote",
  },
} as const;

export function createBranchTargetPickerSource(
  operation: BranchTargetOperation,
  input: CreateBranchTargetPickerSourceInput,
): PaletteSource<BranchTargetPickItem> {
  const t = i18next.t.bind(i18next);
  const text = TEXT[operation];
  const current = input.currentBranch?.trim() || null;
  return {
    id: `git.${operation}-target-picker`,
    title: input.title ?? (current ? t(text.titleWithBranch, { current }) : t(text.title)),
    placeholder: input.placeholder ?? t(text.placeholder),
    emptyQueryMessage: t(text.loadingBranches),
    noResultsMessage: t(text.noMatchingBranches),
    searchOnEmptyQuery: true,

    async search(query, signal): Promise<readonly BranchTargetPickItem[]> {
      const branches = await input.listBranches(input.workspaceId, signal);
      if (signal.aborted || !branches) return [];
      const lowerQuery = query.trim().toLowerCase();
      return buildBranchTargetItems(operation, branches, current).filter((item) =>
        matchesTargetQuery(item, lowerQuery),
      );
    },

    accept(item): void {
      input.acceptTarget(item.ref, item);
    },
  };
}

export function buildBranchTargetItems(
  operation: BranchTargetOperation,
  branches: BranchList,
  currentBranch: string | null = branches.current?.current ?? null,
): BranchTargetPickItem[] {
  const t = i18next.t.bind(i18next);
  const text = TEXT[operation];
  const current = currentBranch ?? branches.current?.current ?? null;
  const locals = [...branches.local]
    .filter((name) => name !== current)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({
      id: `${operation}-local:${name}`,
      label: name,
      description: t(text.descriptionLocal),
      kindLabel: t("files:git.pickerKind.branch"),
      kind: "local" as const,
      ref: name,
    }));

  const remotes = [...branches.remote]
    .filter((name) => !name.endsWith("/HEAD"))
    .filter((name) => name !== current)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({
      id: `${operation}-remote:${name}`,
      label: name,
      description: t(text.descriptionRemote),
      kindLabel: t("files:git.pickerKind.remote"),
      kind: "remote" as const,
      ref: name,
    }));

  return [...locals, ...remotes];
}

function matchesTargetQuery(item: BranchTargetPickItem, lowerQuery: string): boolean {
  if (lowerQuery.length === 0) return true;
  return [item.label, item.description, item.kindLabel, item.ref].some((value) =>
    value?.toLowerCase().includes(lowerQuery),
  );
}
