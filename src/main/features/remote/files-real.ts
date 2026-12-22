import { promises as nodeFs } from "node:fs";
import path from "node:path";
import { RpcErrorCode, type RpcResult } from "../../../../packages/remote-protocol/src";
import { FS_ERROR, hasFsErrorCode } from "../../../shared/fs/errors";
import { isAutoMountPath } from "../../../shared/fs/outside-url";
import type { DirEntry } from "../../../shared/fs/types";
import type { FsProvider } from "../fs/bridge/provider";
import { networkLinkOf } from "../fs/link-walk";
import { grantRequired } from "./file-grants";
import { validFileName } from "./file-io";
import {
  absoluteIn,
  clean,
  forbidden,
  inNetworkFolder,
  inside,
  namesNetworkPath,
  type PathStyle,
  type Place,
  placeOf,
  type RemoteFiles,
  refuseFolderRead,
  refuseNetworkRead,
  styleOf,
  WINDOWS_ABSOLUTE,
  within,
} from "./files-paths";
import type { UntrackedText } from "./git";
import { RpcFailure } from "./room";

type LinkMode = "auto" | "click";

export async function networkLinkRefusal(
  absolute: string,
  asked: string,
  mode: LinkMode = "auto",
): Promise<RpcFailure | null> {
  if (namesNetworkPath(asked, absolute)) return null;
  let hop: string | null;
  try {
    hop = await networkLinkOf(absolute);
  } catch {
    return forbidden(`${asked} goes through too many links`);
  }
  if (hop === null) return null;
  if (mode === "click" && isAutoMountPath(path.posix.normalize(hop.replace(/\\/g, "/")))) {
    return null;
  }
  return forbidden(`${asked} leads to a network or device path through a link`);
}

async function refuseNetworkLink(
  absolute: string,
  asked: string,
  mode: LinkMode = "auto",
): Promise<void> {
  const refusal = await networkLinkRefusal(absolute, asked, mode);
  if (refusal) throw refusal;
}

export async function outsideRealPath(
  absolute: string,
  asked: string,
  mode: LinkMode,
): Promise<string> {
  return realOf(absolute, asked, mode);
}

export async function realOf(
  absolute: string,
  asked: string,
  mode: LinkMode = "auto",
): Promise<string> {
  await refuseNetworkLink(absolute, asked, mode);
  return nodeFs.realpath(absolute).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      throw new RpcFailure(RpcErrorCode.NotFound, `${asked} does not exist`);
    }
    throw new RpcFailure(RpcErrorCode.Unavailable, "the file could not be resolved");
  });
}

export async function placeToRead(
  files: RemoteFiles,
  workspaceId: string,
  root: string,
  folders: readonly string[],
  asked: string,
): Promise<Place | { kind: "folder"; absolute: string; output: true }> {
  let place: Place;
  try {
    place = placeOf(root, folders, asked);
  } catch (error) {
    if (!(error instanceof RpcFailure) || error.code !== RpcErrorCode.Forbidden) throw error;
    if (asked.includes("\0")) throw error;
    const real = await underRealRoot(files, workspaceId, root, asked);
    if (real !== null) return real;
    if (!files.named) throw error;
    const style = styleOf(root);
    const wanted = clean(style, asked);
    refuseNetworkRead(asked, wanted);
    const same = (a: string) =>
      style.windows ? a.toLowerCase() === wanted.toLowerCase() : a === wanted;
    const named = await files.named(workspaceId);
    if (!named.some((o) => same(clean(style, o)))) {
      const absolute = style.windows ? WINDOWS_ABSOLUTE.test(asked) : asked.startsWith("/");
      throw absolute ? grantRequired(error.message) : error;
    }
    return { kind: "folder", absolute: wanted, output: true };
  }
  if (place.kind === "folder") refuseFolderRead(root, folders, asked, place.absolute);
  return place;
}

async function realRootOf(
  files: Pick<RemoteFiles, "fs">,
  workspaceId: string,
  root: string,
): Promise<string | null> {
  const fs = await files.fs(workspaceId).catch(() => null);
  if (fs?.kind !== "local") return null;
  const real = await nodeFs.realpath(root).catch(() => null);
  return real === null || real === root ? null : real;
}

async function underRealRoot(
  files: Pick<RemoteFiles, "fs">,
  workspaceId: string,
  root: string,
  asked: string,
): Promise<Place | null> {
  const style = styleOf(root);
  if (!(style.windows ? WINDOWS_ABSOLUTE.test(asked) : asked.startsWith("/"))) return null;
  if (namesNetworkPath(asked, clean(style, asked))) return null;
  const real = await realRootOf(files, workspaceId, root);
  if (real === null) return null;
  const rest = inside(style, clean(style, real), clean(style, asked));
  if (rest === undefined) return null;
  return { kind: "workspace", rel: style.windows ? rest.split("\\").join("/") : rest };
}

export async function placeOrRealRoot(
  files: Pick<RemoteFiles, "fs">,
  workspaceId: string,
  root: string,
  folders: readonly string[],
  asked: string,
): Promise<Place> {
  try {
    return placeOf(root, folders, asked);
  } catch (error) {
    if (!(error instanceof RpcFailure) || asked.includes("\0")) throw error;
    const real = await underRealRoot(files, workspaceId, root, asked);
    if (real === null) throw error;
    return real;
  }
}

export function notFound(error: unknown, asked: string): never {
  if (hasFsErrorCode(error, FS_ERROR.NOT_FOUND)) {
    throw new RpcFailure(RpcErrorCode.NotFound, `${asked} does not exist`);
  }
  if (hasFsErrorCode(error, FS_ERROR.NOT_DIRECTORY)) {
    throw new RpcFailure(RpcErrorCode.InvalidParams, `${asked} is a file: files.read reads it`);
  }
  throw new RpcFailure(
    RpcErrorCode.Unavailable,
    error instanceof Error ? error.message : String(error),
  );
}

export async function throughNoLink(fs: FsProvider, rel: string, asked: string) {
  const parts = rel ? rel.split("/") : [];
  let stat = await fs.stat("").catch((error: unknown) => notFound(error, asked));
  for (let i = 1; i <= parts.length; i++) {
    const prefix = parts.slice(0, i).join("/");
    stat = await fs.stat(prefix).catch((error: unknown) => notFound(error, asked));
    if (stat.isSymlink) throw forbidden(`${prefix} is a link: what it points to is not read`);
  }
  return stat;
}

export function untrackedReader(
  fs: (workspaceId: string) => Promise<FsProvider>,
  rootOf: (workspaceId: string) => string | undefined,
) {
  return async (
    workspaceId: string,
    absolute: string,
    maxBytes: number,
  ): Promise<UntrackedText> => {
    const root = rootOf(workspaceId);
    if (root === undefined) throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
    const place = placeOf(root, [], absolute);
    if (place.kind !== "workspace")
      throw forbidden(`${absolute} is outside the workspace's folder`);
    validatePathParts(root, place.rel);
    const provider = await fs(workspaceId);
    await throughNoLink(provider, place.rel, absolute);
    const read = await provider.readRange(place.rel, 0, maxBytes);
    if (read.kind === "missing") return { text: "", truncated: false };
    const bytes = Buffer.from(read.base64, "base64");
    return {
      text: new TextDecoder("utf-8").decode(bytes, { stream: true }),
      truncated: read.sizeBytes > bytes.length,
    };
  };
}

export async function folderIn(
  fs: FsProvider | null,
  root: string,
  asked: string,
): Promise<string> {
  const place = placeOf(root, [], asked);
  if (place.kind !== "workspace") throw forbidden(`${asked} is outside the workspace's folder`);
  validatePathParts(root, place.rel);
  if (fs) {
    const stat = await throughNoLink(fs, place.rel, asked);
    if (stat.type !== "dir") {
      throw new RpcFailure(RpcErrorCode.InvalidParams, `${asked} is a file, not a folder`);
    }
  }
  const style = styleOf(root);
  return absoluteIn(style, clean(style, root), place.rel);
}

export async function realWithin(
  fs: FsProvider,
  style: PathStyle,
  folders: readonly string[],
  absolute: string,
): Promise<string> {
  if (fs.kind !== "local") {
    throw new RpcFailure(
      RpcErrorCode.Unavailable,
      "a folder outside the workspace's is read only on this computer, not on its host",
    );
  }
  if (!inNetworkFolder(style.windows, absolute, folders))
    await refuseNetworkLink(absolute, absolute);
  const real = await nodeFs.realpath(absolute).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT")
      throw new RpcFailure(RpcErrorCode.NotFound, `${absolute} does not exist`);
    throw new RpcFailure(RpcErrorCode.Unavailable, "the file could not be resolved");
  });
  const granting = folders.filter(
    (f) => !namesNetworkPath(f) || inNetworkFolder(style.windows, absolute, [f]),
  );
  const reals = await Promise.all(granting.map((f) => nodeFs.realpath(f).catch(() => null)));
  const canonicalStyle = style.windows ? { ...style, windows: false } : style;
  if (!reals.some((f) => f && within(canonicalStyle, clean(style, f), clean(style, real)))) {
    throw forbidden(`${absolute} leads outside the workspace's folders`);
  }
  return real;
}

export type Entry = RpcResult<"files.list">["entries"][number];

export function entryOf(entry: DirEntry): Entry {
  const kind = entry.type === "dir" ? "dir" : entry.type === "symlink" ? "link" : "file";
  return {
    name: entry.name,
    kind,
    ...(kind === "file" && entry.size !== undefined ? { size: entry.size } : {}),
  };
}

export function validatePathParts(root: string, relative: string): void {
  const style = styleOf(root);
  if (relative && !relative.split("/").every((part) => validFileName(part, style.path))) {
    throw forbidden("that path contains an invalid name");
  }
}
