import {
  type RemoteWorkspace,
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../../packages/remote-protocol/src";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { WorkspaceColorSchema } from "../../../../shared/types/workspace-color";
import { tryGetMainT } from "../../../i18n";
import type { CliServices } from "../../cli/context";
import { type FolderSystem, folderToAdd, SYSTEM_FOLDERS } from "../folders";
import { RpcFailure } from "../room";
import { unavailable, workspaceOf } from "./common";

export function remoteWorkspace(w: WorkspaceMeta, git?: RemoteWorkspace["git"]): RemoteWorkspace {
  return {
    id: w.id,
    name: w.name,
    path: w.rootPath,
    ...(w.task
      ? { parentId: w.task.parentId }
      : { ...(w.pinned ? { pinned: true } : {}), color: w.color }),
    ...(git ? { git } : {}),
  };
}

export function editWorkspace(
  services: CliServices,
  { workspaceId, name, color, pinned }: RpcParams<"workspace.edit">,
): RpcResult<"workspace.edit"> {
  const workspace = workspaceOf(services, workspaceId);
  if (!workspace) throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
  const invalid = (message: string) => new RpcFailure(RpcErrorCode.InvalidParams, message);
  if (workspace.task) throw invalid("a worktree is not edited: edit its workspace");
  const chosen = WorkspaceColorSchema.optional().safeParse(color);
  if (!chosen.success) throw invalid("no such color");
  const edit = {
    ...(name !== undefined && name !== workspace.name ? { name } : {}),
    ...(chosen.data !== undefined && chosen.data !== workspace.color ? { color: chosen.data } : {}),
    ...(pinned !== undefined && pinned !== workspace.pinned ? { pinned } : {}),
  };
  const edited =
    Object.keys(edit).length > 0 ? services.editWorkspace(workspaceId, edit) : workspace;
  return { workspace: remoteWorkspace(edited) };
}

export async function createWorkspace(
  services: CliServices,
  { path: asked, name }: RpcParams<"workspace.create">,
  device: string | undefined,
  system: FolderSystem = SYSTEM_FOLDERS,
): Promise<RpcResult<"workspace.create">> {
  const rootPath = await folderToAdd(asked, system);
  const { workspace, added } = await services
    .addWorkspace({ kind: "local", rootPath }, name)
    .catch(unavailable);
  if (added) {
    const t = tryGetMainT();
    const from = device ?? "another device";
    const title = t ? String(t("common:remoteNotice.workspaceAdded", { device: from })) : "";
    services.notify(workspace.id, "", title || `Workspace added from ${from}`, rootPath);
  }
  return {
    workspace: remoteWorkspace(workspace),
    created: added,
  };
}
