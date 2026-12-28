import { isPeerWindowsPath, joinPeerPath, peerPathKey } from "../../../utils/peer-path";

export interface FolderListing {
  readonly path: string;
  readonly parent?: string;
  readonly home?: string;
  readonly roots?: readonly string[];
  readonly entries: readonly { readonly name: string }[];
  readonly truncated?: boolean;
}

export interface FolderQuery {
  readonly path?: string;
  readonly hidden: boolean;
}

export type FolderFailureKind = "missing" | "ended" | "failed";

export class FolderFailure extends Error {
  constructor(
    readonly kind: FolderFailureKind,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

export type BrowseFolder = (query: FolderQuery) => Promise<FolderListing>;

export function isHiddenName(name: string): boolean {
  return name.startsWith(".");
}

export function splitFolderInput(input: string): { dir: string; partial: string } {
  const windows = isPeerWindowsPath(input);
  const at = Math.max(input.lastIndexOf("/"), windows ? input.lastIndexOf("\\") : -1);
  if (at < 0) return { dir: "", partial: input };
  const keepsSeparator = at === 0 || (windows && at === 2);
  return { dir: input.slice(0, keepsSeparator ? at + 1 : at), partial: input.slice(at + 1) };
}

export function openFolderInput(folder: string): string {
  return joinPeerPath(folder, "");
}

export function sameFolder(a: string, b: string): boolean {
  return peerPathKey(a) === peerPathKey(b);
}

export function matchingFolders(
  entries: FolderListing["entries"],
  partial: string,
  showHidden: boolean,
): FolderListing["entries"] {
  const needle = partial.toLowerCase();
  return entries.filter(
    ({ name }) =>
      name.toLowerCase().startsWith(needle) &&
      (showHidden || isHiddenName(partial) || !isHiddenName(name)),
  );
}
