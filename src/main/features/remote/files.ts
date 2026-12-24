import { promises as nodeFs } from "node:fs";
import {
  MAX_BYTES_CHUNK,
  MAX_LIST_ENTRIES,
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../packages/remote-protocol/src";
import { FS_ERROR, hasFsErrorCode } from "../../../shared/fs/errors";
import type { FsPreviewPath } from "../../../shared/fs/protocol";
import { decodable } from "../../../shared/remote/image-size";
import type { FsProvider } from "../fs/bridge/provider";
import {
  absoluteFilePath,
  absoluteIn,
  absoluteReadPath,
  clean,
  DEFAULT_READ_BYTES,
  forbidden,
  IMAGE_CHARS,
  IMAGE_TYPES,
  type ImageType,
  MAX_IMAGE_FILE_BYTES,
  outsideFileSource,
  type Place,
  type RemoteFiles,
  refuseFolderRead,
  SNIFF_BYTES,
  styleOf,
} from "./files-paths";
import {
  type Entry,
  entryOf,
  notFound,
  placeOrRealRoot,
  placeToRead,
  realOf,
  realWithin,
  throughNoLink,
  validatePathParts,
} from "./files-real";
import { fitsInFrame, RpcFailure } from "./room";

export async function listFiles(
  files: RemoteFiles,
  root: string,
  { workspaceId, path: asked, anywhere }: RpcParams<"files.list">,
  approvedPath?: string,
): Promise<RpcResult<"files.list">> {
  const folders = anywhere ? [] : await files.folders(workspaceId);
  const place: Place = anywhere
    ? { kind: "folder", absolute: absoluteReadPath(asked, approvedPath !== undefined) }
    : await placeOrRealRoot(files, workspaceId, root, folders, asked);
  if (!anywhere && place.kind === "folder") refuseFolderRead(root, folders, asked, place.absolute);
  const style = styleOf(root);
  const fs = await files.fs(workspaceId);
  if (!fs.readdirNoLinks)
    throw new RpcFailure(RpcErrorCode.Unavailable, "secure folder listing is unavailable");
  let entries: Entry[];
  let absolute: string;
  if (place.kind === "workspace") {
    validatePathParts(root, place.rel);
    const stat = await throughNoLink(fs, place.rel, asked);
    if (stat.type !== "dir") {
      throw new RpcFailure(RpcErrorCode.InvalidParams, `${asked} is a file: files.read reads it`);
    }
    entries = (
      await fs
        .readdirNoLinks({ relPath: place.rel })
        .catch((error: unknown) => notFound(error, asked))
    ).map(entryOf);
    absolute = absoluteIn(style, clean(style, root), place.rel);
  } else {
    if (fs.kind !== "local") {
      throw new RpcFailure(
        RpcErrorCode.Unavailable,
        "a folder outside the workspace's is listed only on this computer, not on its host",
      );
    }
    if (style.windows) absoluteFilePath(place.absolute);
    const resolved = anywhere
      ? (approvedPath ?? (await outsideFileSource(place.absolute)))
      : await realWithin(fs, style, folders, place.absolute);
    entries = (
      await fs
        .readdirNoLinks({ absolutePath: resolved })
        .catch((error: unknown) => notFound(error, asked))
    ).map(entryOf);
    const stillAllowed = anywhere
      ? await outsideFileSource(place.absolute)
      : await realWithin(fs, style, await files.folders(workspaceId), place.absolute);
    if (stillAllowed !== resolved) throw fileChanged(false);
    absolute = place.absolute;
  }
  entries.sort((a, b) =>
    (a.kind === "dir") !== (b.kind === "dir")
      ? a.kind === "dir"
        ? -1
        : 1
      : a.name.localeCompare(b.name),
  );
  const listing = (count: number) => {
    const truncated = count < entries.length;
    return {
      path: absolute,
      entries: truncated ? entries.slice(0, count) : entries,
      ...(truncated ? { truncated: true } : {}),
    };
  };
  const fits = (count: number) =>
    fitsInFrame({ result: listing(count), pad: "x".repeat(LIST_ENVELOPE_BYTES) });
  let low = 0;
  let high = Math.min(entries.length, MAX_LIST_ENTRIES);
  if (!fits(high)) {
    high -= 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (fits(mid)) low = mid;
      else high = mid - 1;
    }
  } else low = high;
  return listing(low);
}

const LIST_ENVELOPE_BYTES = 1024;

export function textOf(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes, { stream: true });
}

export function looksBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, SNIFF_BYTES).includes(0);
}

export async function readFile(
  files: RemoteFiles,
  root: string,
  {
    workspaceId,
    path: asked,
    maxBytes = DEFAULT_READ_BYTES,
    maxEdge,
    as,
    offset,
    length,
    versioned,
    ifVersion,
    requireVersion,
    anywhere,
  }: RpcParams<"files.read">,
  approvedPath?: string,
  granted?: { path: string; realPath: string | null },
): Promise<RpcResult<"files.read">> {
  const optedIn = versioned === true || ifVersion !== undefined || requireVersion !== undefined;
  if (ifVersion !== undefined && requireVersion !== undefined) {
    throw new RpcFailure(RpcErrorCode.InvalidParams, "use either ifVersion or requireVersion");
  }
  if (requireVersion !== undefined && as !== "bytes") {
    throw new RpcFailure(RpcErrorCode.InvalidParams, 'requireVersion is taken with as: "bytes"');
  }
  if (as !== "bytes" && (offset !== undefined || length !== undefined)) {
    throw new RpcFailure(
      RpcErrorCode.InvalidParams,
      'offset and length are taken with as: "bytes"',
    );
  }
  if (length === 0 && !optedIn) {
    throw new RpcFailure(RpcErrorCode.InvalidParams, "a zero-length read requires version opt-in");
  }
  const folders = anywhere ? [] : await files.folders(workspaceId);
  const place:
    | Place
    | { kind: "folder"; absolute: string; output: true; granted?: { realPath: string | null } } =
    anywhere
      ? { kind: "folder", absolute: absoluteReadPath(asked, approvedPath !== undefined) }
      : granted
        ? {
            kind: "folder",
            absolute: granted.path,
            output: true,
            granted: { realPath: granted.realPath },
          }
        : await placeToRead(files, workspaceId, root, folders, asked);
  const grantedReal = "granted" in place ? place.granted?.realPath : undefined;
  const style = styleOf(root);
  const fs = await files.fs(workspaceId);
  let source: FsPreviewPath;
  let absolute: string;
  if (place.kind === "workspace") {
    if (!place.rel)
      throw new RpcFailure(
        RpcErrorCode.InvalidParams,
        "that is the workspace's folder: files.list lists it",
      );
    validatePathParts(root, place.rel);
    source = { relPath: place.rel };
    absolute = absoluteIn(style, clean(style, root), place.rel);
  } else {
    absolute = place.absolute;
    source = anywhere
      ? { absolutePath: absolute, ...(approvedPath ? { expectedRealPath: approvedPath } : {}) }
      : grantedReal !== undefined
        ? {
            absolutePath: absolute,
            ...(grantedReal !== null ? { expectedRealPath: grantedReal } : {}),
          }
        : "output" in place
          ? {
              absolutePath: absolute,
              ...(fs.kind === "local" ? { expectedRealPath: await realOf(absolute, asked) } : {}),
            }
          : {
              absolutePath: absolute,
              expectedRealPath: await realWithin(fs, style, folders, absolute),
            };
  }
  const mediaType =
    as === "bytes" ? undefined : IMAGE_TYPES[style.path.extname(absolute).toLowerCase()];
  const from = offset ?? 0;
  const readLength = as === "bytes" ? (length ?? MAX_BYTES_CHUNK) : mediaType ? 0 : maxBytes;

  const verifyGrant = async () => {
    if (anywhere || place.kind !== "folder") return;
    if (grantedReal !== undefined) {
      if (grantedReal !== null && (await realOf(absolute, asked, "click")) !== grantedReal) {
        throw fileChanged(requireVersion !== undefined);
      }
      return;
    }
    const currentFolders = await files.folders(workspaceId);
    const current = await placeToRead(files, workspaceId, root, currentFolders, asked);
    if (current.kind !== "folder" || "output" in current !== "output" in place) {
      throw forbidden(`${asked} no longer has the same file grant`);
    }
    if (!("expectedRealPath" in source)) return;
    const real =
      "output" in place
        ? await realOf(absolute, asked)
        : await realWithin(fs, style, currentFolders, absolute);
    if (real !== source.expectedRealPath) throw fileChanged(requireVersion !== undefined);
  };
  const preview = await fs
    .readPreview?.({
      ...source,
      offset: from,
      length: readLength,
      ...(mediaType ? { wholeImage: true } : {}),
      ...(optedIn ? { versionScope: workspaceId, ifVersion, requireVersion } : {}),
    })
    .catch((error: unknown) => previewError(error, asked, requireVersion !== undefined));
  if (preview) {
    await verifyGrant();
    if (preview.kind === "notModified") {
      if (ifVersion !== preview.version) throw fileChanged(false);
      return preview;
    }
    if (requireVersion !== undefined && requireVersion !== preview.version) throw fileChanged(true);
    const version = optedIn ? preview.version : undefined;
    const content =
      as === "bytes"
        ? bytesPreview(absolute, from, preview.base64, preview.sizeBytes)
        : mediaType
          ? await imagePreview(
              files,
              absolute,
              mediaType,
              preview.base64,
              preview.sizeBytes,
              maxEdge,
            )
          : textPreview(absolute, preview.base64, preview.sizeBytes);
    return version === undefined ? content : { ...content, version };
  }

  if (anywhere) {
    const target = await nodeFs.stat(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        throw new RpcFailure(RpcErrorCode.NotFound, `${asked} does not exist`);
      }
      throw new RpcFailure(RpcErrorCode.Unavailable, "the file could not be read");
    });
    if (target.isDirectory()) throw folderReadError(asked);
    if (!target.isFile())
      throw new RpcFailure(RpcErrorCode.InvalidParams, "a regular file is required");
    throw new RpcFailure(
      RpcErrorCode.Unavailable,
      "the filesystem agent must be updated to read this file",
    );
  }
  const legacy = await legacyPreview(
    fs,
    files,
    place,
    asked,
    absolute,
    from,
    readLength,
    mediaType,
    as,
    requireVersion,
    maxEdge,
  );
  await verifyGrant();
  return legacy;
}

async function legacyPreview(
  fs: FsProvider,
  files: RemoteFiles,
  place: Place,
  asked: string,
  absolute: string,
  from: number,
  readLength: number,
  mediaType: (typeof IMAGE_TYPES)[string] | undefined,
  as: "bytes" | undefined,
  requireVersion: string | undefined,
  maxEdge: number | undefined,
): Promise<RpcResult<"files.read">> {
  let size: number | undefined;
  if (place.kind === "workspace") {
    const stat = await throughNoLink(fs, place.rel, asked);
    if (stat.type === "dir") throw folderReadError(asked);
    size = stat.size;
  }
  if (requireVersion !== undefined) throw fileChanged(true);
  const range = (length: number, from = 0) =>
    (place.kind === "workspace"
      ? fs.readRange(place.rel, from, length)
      : fs.readAbsoluteRange(place.absolute, from, length)
    ).catch((error: unknown) => notFound(error, asked));

  if (as === "bytes") {
    const read = await range(readLength, from);
    if (read.kind === "missing")
      throw new RpcFailure(RpcErrorCode.NotFound, `${asked} does not exist`);
    return bytesPreview(absolute, from, read.base64, read.sizeBytes);
  }

  if (mediaType) {
    let total = size;
    if (total === undefined) {
      const head = await range(1);
      if (head.kind === "missing")
        throw new RpcFailure(RpcErrorCode.NotFound, `${asked} does not exist`);
      total = head.sizeBytes;
    }
    if (total <= MAX_IMAGE_FILE_BYTES) {
      const whole = await (place.kind === "workspace"
        ? fs.readBinary(place.rel)
        : fs.readAbsoluteBinary(place.absolute)
      ).catch((error: unknown) => notFound(error, asked));
      if (whole.kind === "missing")
        throw new RpcFailure(RpcErrorCode.NotFound, `${asked} does not exist`);
      return imagePreview(files, absolute, mediaType, whole.base64, total, maxEdge);
    }
    return { kind: "binary", path: absolute, size: total };
  }

  const read = await range(readLength);
  if (read.kind === "missing")
    throw new RpcFailure(RpcErrorCode.NotFound, `${asked} does not exist`);
  return textPreview(absolute, read.base64, size ?? read.sizeBytes);
}

function folderReadError(asked: string): RpcFailure {
  return new RpcFailure(RpcErrorCode.InvalidParams, `${asked} is a folder: files.list lists it`);
}

function fileChanged(pinned: boolean): RpcFailure {
  return new RpcFailure(
    pinned ? RpcErrorCode.InvalidParams : RpcErrorCode.Unavailable,
    pinned ? "file version changed" : "the file changed while it was being read",
  );
}

function previewError(error: unknown, asked: string, pinned: boolean): never {
  if (hasFsErrorCode(error, FS_ERROR.OUT_OF_WORKSPACE)) {
    throw forbidden(`${asked} leads outside the workspace's file grant or goes through a link`);
  }
  if (hasFsErrorCode(error, FS_ERROR.IS_DIRECTORY)) throw folderReadError(asked);
  if (hasFsErrorCode(error, FS_ERROR.NOT_FOUND)) {
    throw new RpcFailure(RpcErrorCode.NotFound, `${asked} does not exist`);
  }
  if (hasFsErrorCode(error, FS_ERROR.STALE)) throw fileChanged(pinned);
  throw new RpcFailure(RpcErrorCode.Unavailable, "the file could not be read");
}

function bytesPreview(path: string, offset: number, data: string, size: number) {
  return { kind: "bytes" as const, path, data, offset, size };
}

async function imagePreview(
  files: RemoteFiles,
  path: string,
  mediaType: ImageType,
  data: string,
  size: number,
  maxEdge?: number,
): Promise<Extract<RpcResult<"files.read">, { kind: "image" | "binary" }>> {
  if (size <= MAX_IMAGE_FILE_BYTES) {
    const bytes = Buffer.from(data, "base64");
    if (decodable(bytes)) {
      const fits = data.length <= IMAGE_CHARS;
      const shrunk =
        fits && maxEdge === undefined
          ? "as-is"
          : await files.shrink(bytes, mediaType, IMAGE_CHARS, maxEdge);
      if (shrunk && shrunk !== "as-is") return { kind: "image", path, ...shrunk, size };
      if (fits) return { kind: "image", path, mediaType, data, size };
    }
  }
  return { kind: "binary", path, size };
}

function textPreview(
  absolute: string,
  base64: string,
  total: number,
): Extract<RpcResult<"files.read">, { kind: "text" | "binary" }> {
  const bytes = Buffer.from(base64, "base64");
  if (looksBinary(bytes)) return { kind: "binary", path: absolute, size: total };
  let text = textOf(bytes);
  let truncated = bytes.length < total;
  while (
    !fitsInFrame({
      result: { kind: "text", path: absolute, text, size: total, truncated },
      pad: "x".repeat(1024),
    })
  ) {
    text = text.slice(0, Math.floor((text.length * 3) / 4));
    truncated = true;
  }
  return { kind: "text", path: absolute, text, size: total, truncated };
}
