import fs from "node:fs";
import { FS_ERROR, fsCodeFromErrno, fsErrorMessage } from "../../../shared/fs/errors";
import { ipcContract } from "../../../shared/ipc/contract";
import { validateArgs } from "../../infra/ipc-router/index";
import { UnsupportedSshWorkspaceError } from "../workspace/guards";
import type { WorkspaceManager } from "../workspace/manager";
import { resolveLocalWorkspacePath } from "../workspace/path-safety";
import { getElectronSystemShell, type SystemShell } from "./open-path";

const c = ipcContract.fs.call;

export function showItemInFolderHandler(
  manager: WorkspaceManager,
  shellImpl: Pick<SystemShell, "showItemInFolder"> = getElectronSystemShell(),
): (args: unknown) => Promise<void> {
  return async (args: unknown): Promise<void> => {
    const { workspaceId, relPath } = validateArgs(c.showItemInFolder.args, args);
    let abs: string;
    try {
      abs = resolveLocalWorkspacePath(manager, workspaceId, relPath, "reveal workspace files");
    } catch (e: unknown) {
      if (e instanceof UnsupportedSshWorkspaceError) {
        throw new Error(fsErrorMessage(FS_ERROR.UNSUPPORTED_REMOTE, workspaceId));
      }
      throw e;
    }

    try {
      await fs.promises.access(abs);
    } catch (e: unknown) {
      const code = fsCodeFromErrno((e as NodeJS.ErrnoException).code);
      if (code) throw new Error(fsErrorMessage(code, abs));
      throw e;
    }

    shellImpl.showItemInFolder(abs);
  };
}
