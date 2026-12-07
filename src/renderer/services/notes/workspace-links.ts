import { isAbsoluteOutsidePath } from "../../../shared/fs/outside-url";
import { isWindowsPath, relativeTo } from "../../../shared/fs/relative-path";

export function workspaceLinkPath(path: string, root: string): string {
  return relativeTo(path, root) || path;
}

export function workspaceFilePath(root: string, path: string): string {
  if (isAbsoluteOutsidePath(path) || isWindowsPath(path)) return path;
  const windows = isWindowsPath(root);
  const base = root.replace(/[\\/]+$/, "");
  return windows ? `${base}\\${path.replaceAll("/", "\\")}` : `${base}/${path}`;
}
