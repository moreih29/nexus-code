import path from "node:path";
import { RpcErrorCode } from "../../../../packages/remote-protocol/src";
import {
  isAutoMountPath,
  isDevicePath,
  isNetworkOrDevicePath,
  windowsPathKind,
} from "../../../shared/fs/outside-url";
import type { FsProvider } from "../fs/bridge/provider";
import { asciiLower } from "../fs/outside-grants";
import { validFileName } from "./file-io";
import { realOf } from "./files-real";
import { MAX_MESSAGE_BYTES, RpcFailure } from "./room";

export const DEFAULT_READ_BYTES = 128 * 1024;

export const IMAGE_CHARS = MAX_MESSAGE_BYTES - 2048;

export const MAX_IMAGE_FILE_BYTES = 32 * 1024 * 1024;

export const SNIFF_BYTES = 8000;

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export type ShrunkImage = { mediaType: ImageType; data: string } | "as-is" | null;

export const IMAGE_TYPES: Readonly<Record<string, ImageType>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export interface RemoteFiles {
  fs: (workspaceId: string) => Promise<FsProvider>;
  folders: (workspaceId: string) => Promise<readonly string[]>;
  named?: (workspaceId: string) => Promise<readonly string[]>;
  shrink: (
    bytes: Buffer,
    mediaType: ImageType,
    maxChars: number,
    maxEdge?: number,
  ) => ShrunkImage | Promise<ShrunkImage>;
}

export type Place = { kind: "workspace"; rel: string } | { kind: "folder"; absolute: string };

export function forbidden(message: string): RpcFailure {
  return new RpcFailure(RpcErrorCode.Forbidden, message);
}

export const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/;

const WINDOWS_ANCHORED = /^(?:[\\/]|[A-Za-z]:)/;

export interface PathStyle {
  readonly windows: boolean;
  readonly sep: "/" | "\\";
  readonly path: typeof path.posix;
}

const POSIX: PathStyle = { windows: false, sep: "/", path: path.posix };
const WINDOWS: PathStyle = { windows: true, sep: "\\", path: path.win32 };

export function styleOf(root: string): PathStyle {
  return WINDOWS_ABSOLUTE.test(root) ? WINDOWS : POSIX;
}

const trimSlashes = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p);

export function clean(style: PathStyle, p: string): string {
  if (!style.windows) return trimSlashes(path.posix.normalize(p));
  const normal = path.win32.normalize(p);
  const root = path.win32.parse(normal).root;
  return normal.length > root.length ? normal.replace(/\\+$/, "") : normal;
}

export function inside(style: PathStyle, outer: string, inner: string): string | undefined {
  const head = inner.slice(0, outer.length);
  if (style.windows ? head.toLowerCase() !== outer.toLowerCase() : head !== outer) return;
  if (inner.length === outer.length) return "";
  if (outer.endsWith(style.sep)) return inner.slice(outer.length);
  return inner[outer.length] === style.sep ? inner.slice(outer.length + 1) : undefined;
}

export function within(style: PathStyle, outer: string, inner: string): boolean {
  return inside(style, outer, inner) !== undefined;
}

export function absoluteIn(style: PathStyle, base: string, rel: string): string {
  if (!rel) return base;
  return style.windows ? path.win32.join(base, rel) : `${base}/${rel}`;
}

export function hostFilePath(root: string, p: string): string {
  const style = styleOf(root);
  return clean(style, style.windows ? p.replace(/\//g, "\\") : p);
}

export function isAbsoluteFor(root: string, p: string): boolean {
  return styleOf(root).windows ? WINDOWS_ABSOLUTE.test(p) : p.startsWith("/");
}

export function sameHostPath(root: string, a: string, b: string): boolean {
  const left = hostFilePath(root, a);
  const right = hostFilePath(root, b);
  return styleOf(root).windows ? asciiLower(left) === asciiLower(right) : left === right;
}

export function placeOf(root: string, folders: readonly string[], asked: string): Place {
  if (asked.includes("\0")) throw forbidden("that is no path");
  const style = styleOf(root);
  const base = clean(style, root);
  const absolutePath = style.windows ? WINDOWS_ABSOLUTE.test(asked) : asked.startsWith("/");
  if (!absolutePath) {
    if (style.windows && WINDOWS_ANCHORED.test(asked)) {
      throw forbidden(`${asked} is outside the workspace's folders`);
    }
    const rel = clean(style, asked || ".");
    if (rel === ".." || rel.startsWith(`..${style.sep}`)) {
      throw forbidden(`${asked} is outside the workspace's folder`);
    }
    return { kind: "workspace", rel: rel === "." ? "" : rel.split(style.sep).join("/") };
  }
  const absolute = clean(style, asked);
  const rest = inside(style, base, absolute);
  if (rest !== undefined) {
    return { kind: "workspace", rel: style.windows ? rest.split("\\").join("/") : rest };
  }
  const folder = folders.map((f) => clean(style, f)).find((f) => within(style, f, absolute));
  if (folder) return { kind: "folder", absolute };
  throw forbidden(`${asked} is outside the workspace's folders`);
}

export function absoluteFilePath(asked: string): string {
  const windows = process.platform === "win32";
  if (
    asked.includes("\0") ||
    (windows ? !WINDOWS_ABSOLUTE.test(asked) || isDevicePath(asked) : !path.isAbsolute(asked))
  ) {
    throw forbidden("an absolute file path on this computer is required");
  }
  const cleanPath = clean(windows ? WINDOWS : POSIX, asked);
  const parts = cleanPath.slice(path.parse(cleanPath).root.length).split(path.sep).filter(Boolean);
  if (windows && !parts.every((part) => validFileName(part, path))) {
    throw forbidden("that is no file path on this computer");
  }
  return cleanPath;
}

function readForms(asked: string, cleaned: readonly string[]): string[] {
  return [asked, ...cleaned].flatMap((p) => [p, path.posix.normalize(p)]);
}

function refuseDeviceRead(asked: string, absolute: string, done = "read"): void {
  if (readForms(asked, [absolute]).some(isDevicePath)) {
    throw forbidden(`${asked} is a device path: it is not ${done} from another device`);
  }
}

export function namesNetworkPath(asked: string, ...cleaned: string[]): boolean {
  return readForms(asked, cleaned).some((p) => isNetworkOrDevicePath(p) || isAutoMountPath(p));
}

const FIRMLINKED = ["system", "volumes", "data"];

export function networkRootOf(p: string): string | null {
  if (windowsPathKind(p) === "unc") {
    const share = /^\\\\([^\\]+)\\([^\\]+)/.exec(path.win32.normalize(p));
    return share ? asciiLower(`\\\\${share[1]}\\${share[2]}`) : null;
  }
  if (!isAutoMountPath(p)) return null;
  const parts = path.posix
    .normalize(p)
    .split("/")
    .filter(Boolean)
    .map((part) => part.toLowerCase());
  const top = FIRMLINKED.every((part, i) => parts[i] === part) ? FIRMLINKED.length : 0;
  const depth = parts[top] === "network" && parts[top + 1] === "servers" ? 3 : 2;
  const root = parts.slice(top, top + depth);
  return root.length === depth ? `/${root.join("/")}` : null;
}

export function refuseNetworkRead(asked: string, absolute?: string, done = "read"): void {
  if (namesNetworkPath(asked, ...(absolute === undefined ? [] : [absolute]))) {
    throw forbidden(`${asked} is a network or device path: it is not ${done} from another device`);
  }
}

export function absoluteReadPath(asked: string, consented = false): string {
  const absolute = absoluteFilePath(asked);
  refuseDeviceRead(asked, absolute);
  if (!consented) refuseNetworkRead(asked, absolute);
  return absolute;
}

export function inNetworkFolder(
  windows: boolean,
  absolute: string,
  folders: readonly string[],
): boolean {
  if (!windows) {
    const target = clean(POSIX, absolute);
    return (
      isAutoMountPath(target) &&
      folders.some((folder) => {
        const outer = clean(POSIX, folder);
        return isAutoMountPath(outer) && within(POSIX, outer, target);
      })
    );
  }
  if (windowsPathKind(absolute) !== "unc") return false;
  const target = asciiLower(clean(WINDOWS, absolute));
  return folders.some((folder) => {
    const outer = clean(WINDOWS, folder);
    if (windowsPathKind(outer) !== "unc") return false;
    const key = asciiLower(outer);
    return target === key || target.startsWith(key.endsWith("\\") ? key : `${key}\\`);
  });
}

export function refuseOutsideRead(
  windows: boolean,
  folders: readonly string[],
  asked: string,
  absolute: string,
  done: "read" | "written" = "read",
): void {
  refuseDeviceRead(asked, absolute, done);
  if (inNetworkFolder(windows, absolute, folders)) return;
  refuseNetworkRead(asked, absolute, done);
}

export function refuseFolderRead(
  root: string,
  folders: readonly string[],
  asked: string,
  absolute: string,
): void {
  refuseOutsideRead(styleOf(root).windows, folders, asked, absolute);
}

export async function outsideFileSource(asked: string): Promise<string> {
  return realOf(absoluteFilePath(asked), asked);
}
