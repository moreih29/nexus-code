import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { CustomScheme } from "electron";
import * as electron from "electron";
import { MAX_BYTES_CHUNK } from "../../../../packages/remote-protocol/src";
import { outsideWorkspaceOf } from "../../../shared/fs/outside-url";
import { PEER_HOST, type PeerWorkspace, peerFileOf, peerOf } from "../../../shared/fs/peer-url";
import { scopedSegments, scopeIdOf } from "../../../shared/preview/scope-url";
import { isOutsideGranted, resolveOutsideGrant } from "../fs/outside-grants";
import { isGuardedPeerViewFile } from "../fs/read-guard";
import type { WorkspaceManager } from "../workspace/manager";
import {
  logger,
  type PeerPiece,
  partialResponse,
  requestedRange,
  responseHeaders,
  servePeerFile,
  serveViaAgent,
  unsatisfiable,
} from "./nexus-workspace-pieces";
import {
  type PreviewScope,
  type PreviewScopes,
  reachesHidden,
  realpathNative,
} from "./preview-scopes";

const LOADED_WITH_CORS = /\.(m?js|css|woff2?|ttf|otf)$/i;

function readableBy(response: Response, readable: boolean): Response {
  if (response.ok && readable) response.headers.set("Access-Control-Allow-Origin", "*");
  return response;
}

function joinScoped(dir: string, segments: readonly string[]): string {
  return dir === "/" || /^[A-Za-z]:\/?$/.test(dir)
    ? `${dir.replace(/\/?$/, "/")}${segments.join("/")}`
    : `${dir}/${segments.join("/")}`;
}

function comparablePath(p: string): string {
  return process.platform === "win32" ? p.replace(/\\/g, "/").toLowerCase() : p;
}

export async function realScopedPath(
  dir: string,
  target: string,
  page = "",
): Promise<string | null> {
  try {
    const [realDir, real, realPage] = await Promise.all([
      realpathNative(dir),
      realpathNative(target),
      realpathNative(page ? joinScoped(dir, page.split("/")) : dir),
    ]);
    const base = comparablePath(realDir).replace(/\/+$/, "");
    const inside = comparablePath(real);
    if (!inside.startsWith(`${base}/`)) return null;
    const under = (full: string) => full.slice(base.length + 1).split("/");
    const own = comparablePath(realPage);
    const hidden = reachesHidden(under(inside), own.startsWith(`${base}/`) ? under(own) : [], true);
    return hidden ? null : real;
  } catch {
    return null;
  }
}

async function serveScoped(
  workspaceManager: WorkspaceManager,
  peers: (() => PeerFileReader | null) | undefined,
  scope: PreviewScope,
  segments: readonly string[],
  req: Request,
): Promise<Response> {
  if (reachesHidden(segments, scope.page.split("/"))) {
    logger.warn(`Scoped path is hidden: ${req.url}`);
    return new Response(null, { status: 404 });
  }
  const target = joinScoped(scope.dir, segments);
  const readable = scope.reads || LOADED_WITH_CORS.test(target);
  const peer = peerOf(scope.workspaceId);
  if (peer) {
    const reader = peers?.() ?? null;
    if (!reader) return new Response(null, { status: 404 });
    return readableBy(await servePeerFile(reader, peer, target, req), readable);
  }
  const meta = workspaceManager.list().find((m) => m.id === scope.workspaceId);
  if (!meta) return new Response(null, { status: 404 });
  if (meta.location.kind !== "local") {
    const root = meta.location.remotePath.replace(/\/+$/, "");
    const rel = target.startsWith(`${root}/`) ? target.slice(root.length + 1) : target;
    return readableBy(
      await serveViaAgent(workspaceManager, scope.workspaceId, rel, req.headers.get("range")),
      readable,
    );
  }
  const real = await realScopedPath(scope.dir, target, scope.page);
  if (!real) {
    logger.warn(`Scoped path left its folder or is hidden: ${req.url}`);
    return new Response(null, { status: 404 });
  }
  return serveLocalFile(real, req.headers.get("range"), readable);
}

export type PeerFileReader = (
  peer: PeerWorkspace,
  absPath: string,
  offset: number,
  length: number,
  signal: AbortSignal,
) => Promise<
  | {
      first: PeerPiece;
      read(offset: number, length: number): Promise<PeerPiece>;
      signal?: AbortSignal;
    }
  | "missing"
>;

export const PEER_PIECE_BYTES = MAX_BYTES_CHUNK;

export function buildNexusWorkspaceHandler(
  workspaceManager: WorkspaceManager,
  peers?: () => PeerFileReader | null,
  scopes?: PreviewScopes,
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    let parsed: URL;
    try {
      parsed = new URL(req.url);
    } catch {
      logger.warn(`Invalid URL rejected: ${req.url}`);
      return new Response(null, { status: 404 });
    }

    const scopeId = scopeIdOf(parsed.host);
    if (scopeId !== null) {
      const scope = scopes?.get(scopeId);
      const scoped = scopedSegments(parsed.pathname);
      if (!scope || !scoped || scoped.length === 0) return new Response(null, { status: 404 });
      return serveScoped(workspaceManager, peers, scope, scoped, req);
    }

    const outsideOf = outsideWorkspaceOf(parsed.host);
    const workspaceId = outsideOf ?? parsed.host;
    let segments: string[];
    try {
      segments = parsed.pathname.slice(1).split("/").map(decodeURIComponent);
    } catch {
      return new Response(null, { status: 404 });
    }
    const relPath = segments.join(path.sep);

    if (parsed.host === PEER_HOST) {
      const file = peerFileOf(segments);
      const reader = peers?.() ?? null;
      if (!file || !reader) return new Response(null, { status: 404 });
      return servePeerFile(reader, file.peer, file.absPath, req);
    }

    const metas = workspaceManager.list();
    const meta = metas.find((m) => m.id === workspaceId);
    if (!meta) {
      logger.warn(`Workspace not found: ${workspaceId}`);
      return new Response(null, { status: 404 });
    }

    if (outsideOf !== null) {
      const fromDrive =
        meta.location.kind === "local" &&
        process.platform === "win32" &&
        /^[A-Za-z]:$/.test(segments[0] ?? "");
      const absPath = fromDrive ? segments.join("/") : `/${segments.join("/")}`;
      if (meta.location.kind !== "local") {
        if (!isOutsideGranted(workspaceId, absPath)) {
          logger.warn(`Outside path not granted: ${req.url}`);
          return new Response(null, { status: 404 });
        }
        return serveViaAgent(workspaceManager, workspaceId, absPath, req.headers.get("range"));
      }
      const realPath = await resolveOutsideGrant(workspaceId, absPath);
      if (!realPath) {
        logger.warn(`Outside path not granted: ${req.url}`);
        return new Response(null, { status: 404 });
      }
      return serveLocalFile(realPath, req.headers.get("range"));
    }

    if (meta.location.kind !== "local" || isGuardedPeerViewFile(workspaceId, relPath)) {
      return serveViaAgent(workspaceManager, workspaceId, relPath, req.headers.get("range"));
    }

    const rootPath = path.resolve(meta.location.rootPath);

    const resolved = path.resolve(rootPath, relPath);
    const rootNorm = rootPath.endsWith(path.sep) ? rootPath : rootPath + path.sep;
    if (resolved !== rootPath && !resolved.startsWith(rootNorm)) {
      logger.warn(`Path traversal attempt rejected: ${req.url}`);
      return new Response(null, { status: 404 });
    }

    let realPath: string;
    try {
      realPath = await fs.promises.realpath(resolved);
    } catch {
      logger.warn(`File not found or inaccessible: ${resolved}`);
      return new Response(null, { status: 404 });
    }

    const realRootNorm = rootPath.endsWith(path.sep) ? rootPath : rootPath + path.sep;
    let realRoot: string;
    try {
      realRoot = await fs.promises.realpath(rootPath);
    } catch {
      logger.warn(`Workspace root not accessible: ${rootPath}`);
      return new Response(null, { status: 404 });
    }
    const realRootResolved = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;

    if (
      realPath !== realRoot &&
      !realPath.startsWith(realRootResolved) &&
      !realPath.startsWith(realRootNorm)
    ) {
      logger.warn(`Symlink escape rejected: ${realPath}`);
      return new Response(null, { status: 404 });
    }

    return serveLocalFile(realPath, req.headers.get("range"));
  };
}

async function serveLocalFile(
  realPath: string,
  rangeHeader: string | null,
  readable = false,
): Promise<Response> {
  if (rangeHeader !== null) {
    try {
      const { size } = await fs.promises.stat(realPath);
      const range = requestedRange(rangeHeader, size);
      if (range === "unsatisfiable") return unsatisfiable(size);
      if (range !== null) {
        const stream = fs.createReadStream(realPath, { start: range.start, end: range.end });
        const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
        return readableBy(partialResponse(body, range, size, realPath), readable);
      }
    } catch (err) {
      logger.warn(`Failed to read file: ${realPath} — ${(err as Error).message}`);
      return new Response(null, { status: 404 });
    }
  }

  try {
    const stat = await fs.promises.stat(realPath);
    if (!stat.isFile()) {
      logger.warn(`Not a file: ${realPath}`);
      return new Response(null, { status: 404 });
    }
    const body = Readable.toWeb(fs.createReadStream(realPath)) as ReadableStream<Uint8Array>;
    return new Response(body, { status: 200, headers: responseHeaders(realPath, readable) });
  } catch (err) {
    logger.warn(`Failed to read file: ${realPath} — ${(err as Error).message}`);
    return new Response(null, { status: 404 });
  }
}

export const NEXUS_WORKSPACE_SCHEME: CustomScheme = {
  scheme: "nexus-workspace",
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    bypassCSP: false,
    stream: true,
  },
};

export function installNexusWorkspaceProtocol(
  workspaceManager: WorkspaceManager,
  peers?: () => PeerFileReader | null,
  scopes?: PreviewScopes,
): void {
  electron.protocol.handle(
    "nexus-workspace",
    buildNexusWorkspaceHandler(workspaceManager, peers, scopes),
  );
}
