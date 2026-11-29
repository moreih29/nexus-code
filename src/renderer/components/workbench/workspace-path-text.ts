import { slashWindowsPath } from "../../../shared/fs/relative-path";
import type { WorkspaceMeta } from "../../../shared/types/workspace";

export function secondaryWorkspaceText(workspace: WorkspaceMeta): string {
  const path =
    workspace.location.kind !== "local" ? workspace.location.remotePath : workspace.rootPath;
  return slashWindowsPath(path).split("/").filter(Boolean).slice(-2).join("/");
}
