import type { Stats } from "node:fs";
import { type FileHandle, lstat, mkdir, opendir, realpath, stat, unlink } from "node:fs/promises";
import path from "node:path";
import {
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../packages/remote-protocol/src";
import { createLogger } from "../../../shared/log/main";
import type { AgentFileWrites } from "./agent-file-writes";
import { FILE_WRITE_BUSY, validFileName } from "./file-io";
import { absoluteFilePath, placeOf } from "./files-paths";
import { RpcFailure } from "./room";

export const log = createLogger("remote");
export const MAX_PER_DEVICE = 4;
export const MAX_UPLOADS = 8;
export const MAX_ACTIVE_CHUNKS = 4;
const MAX_RANGES = 4096;
export const MAX_IDLE_MS = 120_000;
const STALE_TEMP_MS = 24 * 60 * 60_000;
const TEMP_UPLOAD = /^\.nexus-push-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.tmp$/;
export const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export type Begin = RpcParams<"files.write.begin">;
export type Scope = Pick<Begin, "path" | "anywhere">;
export type UploadRef = RpcParams<"files.write.abort">;
export type UploadResult = RpcResult<"files.write.end">;
export type Range = [start: number, end: number];
export type Authorize = (destination?: string) => void;

export type ScheduleExpiry = (expire: () => Promise<void>, idleMs: number) => () => void;

export const scheduleExpiry: ScheduleExpiry = (expire, idleMs) => {
  const timer = setTimeout(() => void expire(), idleMs);
  timer.unref();
  return () => clearTimeout(timer);
};

export interface Destination {
  path: string;
  parent: string;
  parentInfo: Stats;
}

export interface Upload {
  device: string;
  request: Begin;
  root: string;
  authorize: Authorize;
  controller: AbortController;
  work: Set<Promise<unknown>>;
  ranges: Range[];
  sealed: boolean;
  started: boolean;
  destination?: Destination;
  agent?: { writer: AgentFileWrites; path: string };
  temporary?: string;
  file?: FileHandle;
  fileInfo?: Stats;
  reserved: number;
  cancelExpiry?: () => void;
  cleanup?: Promise<void>;
}

export const invalid = (message: string) => new RpcFailure(RpcErrorCode.InvalidParams, message);
export const forbidden = (message: string) => new RpcFailure(RpcErrorCode.Forbidden, message);
export const busy = () => new RpcFailure(RpcErrorCode.Unavailable, FILE_WRITE_BUSY);

export function fileError(error: unknown): never {
  if (error instanceof RpcFailure) throw error;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") {
    throw new RpcFailure(RpcErrorCode.NotFound, "the destination's parent folder does not exist");
  }
  if (code === "ENOSPC" || code === "EDQUOT") {
    throw new RpcFailure(RpcErrorCode.Unavailable, "the destination has insufficient disk space");
  }
  if (code === "EACCES" || code === "EPERM") {
    throw forbidden("the destination cannot be written by NexusCode");
  }
  throw error;
}

export function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

export function optionalStat(target: string): Promise<Stats | undefined> {
  return lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

export function workspaceWritePath(root: string, requested: string, directory: boolean): string {
  const place = placeOf(root, [], requested);
  if (place.kind !== "workspace") throw forbidden("the path is outside the workspace's folder");
  if (!place.rel && !directory) throw invalid("the destination is a folder");
  return place.rel;
}

export async function locate(
  root: string,
  request: Scope,
  directory = false,
): Promise<Destination> {
  let asked: string;
  if (request.anywhere) {
    asked = absoluteFilePath(request.path);
  } else {
    const rel = workspaceWritePath(root, request.path, directory);
    asked = absoluteFilePath(path.join(root, rel));
    if (rel) {
      let prefix = root;
      for (const part of rel.split("/").slice(0, -1)) {
        prefix = path.join(prefix, part);
        if ((await lstat(prefix)).isSymbolicLink()) {
          throw forbidden("the path goes through a symbolic link");
        }
      }
    }
  }
  const workspaceRoot = !request.anywhere && !path.relative(root, asked);
  const parent = await realpath(workspaceRoot ? root : path.dirname(asked));
  if (!request.anywhere) {
    const base = await realpath(root);
    if (base !== parent && !parent.startsWith(base.endsWith(path.sep) ? base : base + path.sep)) {
      throw forbidden("the path leads outside the workspace's folder");
    }
  }
  const name = path.basename(asked);
  if (!validFileName(name, path) && !(directory && asked === path.parse(asked).root)) {
    throw invalid("the destination needs a file name");
  }
  const parentInfo = await stat(parent);
  if (!parentInfo.isDirectory()) throw invalid("the destination's parent is not a folder");
  return { path: workspaceRoot ? parent : path.join(parent, name), parent, parentInfo };
}

export async function fileWriteDestination(
  root: string,
  request: Scope,
  directory: boolean,
): Promise<string> {
  try {
    return (await locate(root, request, directory)).path;
  } catch (error) {
    return fileError(error);
  }
}

export async function existingFile(target: string): Promise<Stats | undefined> {
  const current = await optionalStat(target);
  if (current?.isSymbolicLink()) throw forbidden("the destination is a symbolic link");
  if (current && !current.isFile()) throw invalid("the destination is not a regular file");
  return current;
}

export function cover(ranges: Range[], start: number, end: number): void {
  const index = ranges.findIndex((range) => range[1] >= start);
  const at = index === -1 ? ranges.length : index;
  const left = ranges[at];
  const next = left?.[1] === start ? ranges[at + 1] : left;
  if (next && next[0] < end) throw invalid("the piece overlaps bytes already received");
  const joinsLeft = left?.[1] === start;
  const joinsRight = next?.[0] === end;
  if (!joinsLeft && !joinsRight && ranges.length >= MAX_RANGES) {
    throw invalid("the upload has too many gaps between pieces");
  }
  ranges.splice(at, Number(joinsLeft) + Number(joinsRight), [
    joinsLeft ? left[0] : start,
    joinsRight ? next[1] : end,
  ]);
}

export async function makeRemoteDirectory(
  root: string,
  request: Scope,
  authorize: Authorize,
): Promise<RpcResult<"files.mkdir">> {
  try {
    const destination = await locate(root, request, true);
    authorize(destination.path);
    try {
      await mkdir(destination.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const current = await lstat(destination.path);
      if (current.isSymbolicLink()) throw forbidden("the destination is a symbolic link");
      if (!current.isDirectory()) throw invalid("the destination is not a folder");
    }
    return { path: destination.path };
  } catch (error) {
    return fileError(error);
  }
}

export async function removeStaleUploads(
  destination: Destination,
  checkDestination: () => Promise<void>,
): Promise<void> {
  const cutoff = Date.now() - STALE_TEMP_MS;
  const target = path.basename(destination.path).toLowerCase();
  try {
    const folder = await opendir(destination.parent);
    for await (const entry of folder) {
      if (entry.name === target || !entry.isFile() || !TEMP_UPLOAD.test(entry.name)) continue;
      const temporary = path.join(destination.parent, entry.name);
      const info = await optionalStat(temporary).catch(() => undefined);
      if (!info?.isFile() || info.mtimeMs >= cutoff) continue;
      await checkDestination();
      const current = await optionalStat(temporary).catch(() => undefined);
      if (current?.isFile() && current.mtimeMs < cutoff && sameFile(info, current)) {
        await unlink(temporary).catch(() => {});
      }
    }
  } catch {}
}
