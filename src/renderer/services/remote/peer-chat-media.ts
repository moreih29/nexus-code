import { ipcCallResult } from "../../ipc/client";
import { type ChatFiles, type LinkedFile, LinkGrantError, passing } from "../chat/chat-files";
import {
  type ChatMediaAccess,
  type ImageBlock,
  type ImageLoader,
  type PictureSize,
  type RemoteImageRef,
  remoteImageKey,
} from "../chat/model";
import {
  type Attachment,
  attachments,
  failureKind,
  folderNames,
  IMAGE_EDGE,
  linkBatches,
  pictures,
  pictureWorkspace,
  presence,
  resolved,
  THUMBNAIL_EDGE,
  watchedPictures,
} from "./peer-media-caches";
import { base64Bytes, MAX_ACTIVE, type PeerAccess, type ReadAccess } from "./peer-reads";
import { sentImageOf } from "./peer-submissions";

function mediaAccess(
  access: PeerAccess | null,
  target: readonly (string | null)[],
  read: ReadAccess | null,
): ChatMediaAccess | null {
  return (
    access && {
      scope: JSON.stringify([access.scopeId, ...target]),
      signal: read?.signal ?? null,
    }
  );
}

export function peerImageLoader(
  target: { deviceId: string; workspaceId: string; tabId: string; runId?: string },
  access: PeerAccess | null,
  visible = true,
): ImageLoader {
  const site = [target.deviceId, target.workspaceId, target.tabId, target.runId ?? null];
  const current = visible ? (access?.read ?? null) : null;
  const edgeOf = (size: PictureSize) => (size === "thumbnail" ? THUMBNAIL_EDGE : IMAGE_EDGE);
  const key = (ref: RemoteImageRef, size: PictureSize = "screen") =>
    JSON.stringify([...site, edgeOf(size), remoteImageKey(ref)]);
  const sent = (ref: RemoteImageRef) => (target.runId ? undefined : sentImageOf(target, ref));
  return Object.assign(
    (image: ImageBlock, size: PictureSize = "screen") => {
      const ref = image.remote;
      if (!ref || image.data) return Promise.resolve(image);
      const mine = sent(ref);
      if (mine) return Promise.resolve(mine);
      return attachments
        .read(current, key(ref, size), async (signal, known) => {
          const result = await ipcCallResult(
            "remote",
            "peerChatImage",
            {
              ...target,
              maxEdge: edgeOf(size),
              ref,
              ...(known?.version
                ? { ifVersion: known.version }
                : ref.kind !== "held"
                  ? { versioned: true as const }
                  : {}),
            },
            { signal },
          ).catch((error: unknown) => {
            if (known) return null;
            throw error;
          });
          if (result === null) return known as Attachment;
          if (!result.ok) {
            if (known && result.kind === "unavailable") return known;
            throw new Error(result.message);
          }
          const { mediaType, data, version, notModified } = result.value;
          if (notModified) {
            if (!known || version !== known.version || data !== "") {
              throw new Error("unexpected attachment validation result");
            }
            return known;
          }
          if (!data) throw new Error("empty attachment");
          return { image: { mediaType, data }, version: ref.kind === "held" ? undefined : version };
        })
        .then(({ image }) => image);
    },
    {
      access: mediaAccess(access, site, current),
      known: (ref: RemoteImageRef, size?: PictureSize) =>
        sent(ref) ?? attachments.peek(current, key(ref, size))?.image,
      subscribe: (
        ref: RemoteImageRef,
        listener: (image: ImageBlock | null) => void,
        size?: PictureSize,
      ) => attachments.subscribe(current, key(ref, size), (next) => listener(next?.image ?? null)),
    },
  );
}

function splitPath(path: string): { dir: string; name: string } | null {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (cut < 0 || cut === path.length - 1) return null;
  const root = cut === 0 || /^[A-Za-z]:$/.test(path.slice(0, cut));
  return { dir: path.slice(0, root ? cut + 1 : cut), name: path.slice(cut + 1) };
}

export function peerChatFiles(
  { deviceId, workspaceId, tabId }: { deviceId: string; workspaceId: string; tabId?: string },
  access: PeerAccess | null,
  visible = true,
): ChatFiles {
  const where = { deviceId, workspaceId };
  const current = visible ? (access?.read ?? null) : null;
  const key = (path: string) => JSON.stringify([deviceId, workspaceId, path]);
  const grants =
    access?.grants === true && tabId !== undefined ? grantsFor({ ...where, tabId }, current) : {};
  const namesIn = (path: string) =>
    folderNames.read(current, key(path), async (signal) => {
      const result = await ipcCallResult("remote", "peerFilesList", { ...where, path }, { signal });
      if (!result.ok) throw new Error(result.message);
      return {
        files: new Set(result.value.entries.filter((e) => e.kind !== "dir").map((e) => e.name)),
        truncated: result.value.truncated === true,
      };
    });
  const fileThere = (path: string) =>
    presence.read(current, key(path), async (signal) => {
      const result = await ipcCallResult(
        "remote",
        "peerFilesRead",
        { ...where, path, as: "bytes", length: 1, probe: true },
        { signal },
      );
      if (result.ok) return result.value.kind === "bytes";
      if (result.kind === "not-found") return false;
      throw new LinkGrantError(result.message, failureKind(result));
    });
  const pictureKey = (path: string, size: PictureSize) =>
    size === "thumbnail" ? JSON.stringify([deviceId, workspaceId, path, size]) : key(path);
  const picture = (path: string, size: PictureSize = "screen", recheckPending = false) =>
    pictures.read(
      current,
      pictureKey(path, size),
      async (signal, known) => {
        const result = await ipcCallResult(
          "remote",
          "peerFilesRead",
          { ...where, path, ...(size === "thumbnail" ? { maxEdge: THUMBNAIL_EDGE } : {}) },
          { signal },
        ).catch((error: unknown) => {
          if (known) return null;
          throw error;
        });
        if (result === null) return known as ImageBlock;
        if (!result.ok) {
          const failure = new LinkGrantError(result.message, failureKind(result));
          if (known && passing(failure)) return known;
          throw failure;
        }
        if (result.value.kind !== "image") throw new Error("not an image");
        const { data, mediaType, size: bytes } = result.value;
        if (known?.data === data && known.mediaType === mediaType) return known;
        return base64Bytes(data) === bytes
          ? { data, mediaType }
          : { data, mediaType, reduced: true };
      },
      recheckPending,
    );
  return {
    access: mediaAccess(access, [deviceId, workspaceId], current),
    epoch: current?.id ?? null,
    connection: current?.cacheId ?? null,
    async there(paths, shown) {
      if (!current || current.signal.aborted) return new Set<string>();
      const byDir = new Map<string, { path: string; name: string }[]>();
      for (const path of paths) {
        const parts = splitPath(path);
        if (!parts) continue;
        const inDir = byDir.get(parts.dir) ?? [];
        inDir.push({ path, name: parts.name });
        byDir.set(parts.dir, inDir);
      }
      const dirs = [...byDir];
      const found = new Set<string>();
      const unlisted: string[] = [];
      for (let i = 0; i < dirs.length && !current.signal.aborted; i += MAX_ACTIVE) {
        await Promise.all(
          dirs.slice(i, i + MAX_ACTIVE).map(async ([dir, entries]) => {
            const names = await namesIn(dir).catch(() => null);
            for (const { path, name } of entries) {
              if (names?.files.has(name)) found.add(path);
              else if (!names || names.truncated) unlisted.push(path);
            }
          }),
        );
      }
      for (let i = 0; i < unlisted.length && !current.signal.aborted; i += MAX_ACTIVE) {
        await Promise.all(
          unlisted.slice(i, i + MAX_ACTIVE).map(async (path) => {
            const there = await fileThere(path).catch(
              (error: unknown) => shown?.has(path) === true && passing(error),
            );
            if (there) found.add(path);
          }),
        );
      }
      return current.signal.aborted ? new Set() : new Set(paths.filter((path) => found.has(path)));
    },
    async gone(paths) {
      if (!current || current.signal.aborted) return new Set<string>();
      const missing = new Set<string>();
      for (let i = 0; i < paths.length && !current.signal.aborted; i += MAX_ACTIVE) {
        await Promise.all(
          paths.slice(i, i + MAX_ACTIVE).map(async (path) => {
            const there = await fileThere(path).catch(() => true);
            if (!there) missing.add(path);
          }),
        );
      }
      return current.signal.aborted ? new Set() : missing;
    },
    picture: (path, size) => picture(path, size),
    knownPicture(path, size = "screen") {
      return pictures.peek(current, pictureKey(path, size));
    },
    knownThere(path) {
      if (presence.peek(current, key(path)) === true) return true;
      const parts = splitPath(path);
      return (
        parts !== null && folderNames.peek(current, key(parts.dir))?.files.has(parts.name) === true
      );
    },
    subscribePicture(path, listener, size = "screen") {
      if (!current || current.signal.aborted) return () => {};
      const off = pictures.subscribe(current, pictureKey(path, size), listener);
      const workspace = pictureWorkspace(where);
      const watched = watchedPictures.get(workspace) ?? new Set();
      const image = { path, refresh: () => void picture(path, size, true).catch(() => {}) };
      watched.add(image);
      watchedPictures.set(workspace, watched);
      return () => {
        off();
        watched.delete(image);
        if (!watched.size) watchedPictures.delete(workspace);
      };
    },
    ...grants,
  };
}

function grantsFor(
  where: { deviceId: string; workspaceId: string; tabId: string },
  current: ReadAccess | null,
): Pick<ChatFiles, "resolve" | "open" | "knownLink" | "lastLink"> {
  const ask = current ? linkBatches(where, current.signal) : null;
  const key = (link: LinkedFile) =>
    JSON.stringify([where.deviceId, where.workspaceId, where.tabId, link.href, link.source]);
  return {
    knownLink(link) {
      return resolved.peek(current, key(link));
    },
    lastLink(link) {
      return resolved.peek(current, key(link), true);
    },
    resolve(links) {
      return Promise.all(
        links.map((link) =>
          resolved.read(current, key(link), () =>
            ask ? ask(link) : Promise.reject(new Error("peer connection unavailable")),
          ),
        ),
      );
    },
    async open(link, purpose = "open") {
      if (!current) throw new LinkGrantError("peer connection unavailable", "unavailable");
      const result = await ipcCallResult(
        "remote",
        "peerFilesGrant",
        { ...where, ...link, purpose },
        { signal: current.signal },
      );
      if (!result.ok) throw new LinkGrantError(result.message, failureKind(result));
      return result.value.path;
    },
  };
}
