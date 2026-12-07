import { MAX_FILE_RESOLVE_LINKS } from "../../../../packages/remote-protocol/src/rpc";
import type { PeerWorkspace } from "../../../shared/fs/peer-url";
import { ipcCallResult } from "../../ipc/client";
import { type LinkedFile, type LinkFound, LinkGrantError } from "../chat/chat-files";
import type { ImageBlock } from "../chat/model";
import { MAX_ACTIVE, peerReads } from "./peer-reads";

export const IMAGE_EDGE = 2048;
export interface Attachment {
  image: ImageBlock;
  version?: string;
}

export const attachments = peerReads<Attachment>({
  revalidate: true,
  scope: (access) => access.scopeId,
  entries: 128,
  bytes: 16 * 1024 * 1024,
  size: ({ image, version }) =>
    version === undefined
      ? Infinity
      : 2 * (image.data.length + image.mediaType.length + version.length),
});

export interface FolderNames {
  files: ReadonlySet<string>;
  truncated: boolean;
}

export const folderNames = peerReads<FolderNames>({
  entries: 64,
  bytes: 512 * 1024,
  freshMs: 5_000,
  size: ({ files }) => {
    let bytes = 0;
    for (const name of files) bytes += 2 * name.length + 32;
    return bytes;
  },
});

export const THUMBNAIL_EDGE = 512;

export const pictures = peerReads<ImageBlock>(
  {
    entries: 128,
    bytes: 16 * 1024 * 1024,
    revalidate: true,
    size: ({ data, mediaType }) => 2 * (data.length + mediaType.length),
  },
  16,
);

export const watchedPictures = new Map<string, Set<{ path: string; refresh(): void }>>();

export const pictureWorkspace = ({ deviceId, workspaceId }: PeerWorkspace) =>
  JSON.stringify([deviceId, workspaceId]);

export function refreshPeerPictures(peer: PeerWorkspace, matches: (path: string) => boolean): void {
  for (const picture of watchedPictures.get(pictureWorkspace(peer)) ?? []) {
    if (matches(picture.path)) picture.refresh();
  }
}

export const presence = peerReads<boolean>({
  entries: 512,
  bytes: 256 * 1024,
  freshMs: 30_000,
  size: () => 64,
});

export const resolved = peerReads<LinkFound>(
  {
    entries: 1024,
    bytes: 512 * 1024,
    freshMs: 30_000,
    size: (found) => 64 + 2 * (found && "path" in found ? found.path.length : 0),
  },
  MAX_ACTIVE * 4,
);

export const FILE_GRANTS = "files.grants";

export interface Asked {
  link: LinkedFile;
  resolve(found: LinkFound): void;
  reject(reason: unknown): void;
}

export function linkBatches(
  where: { deviceId: string; workspaceId: string; tabId: string },
  signal: AbortSignal,
) {
  let queue: Asked[] = [];
  const flush = () => {
    const asked = queue;
    queue = [];
    for (let at = 0; at < asked.length; at += MAX_FILE_RESOLVE_LINKS) {
      const part = asked.slice(at, at + MAX_FILE_RESOLVE_LINKS);
      void ipcCallResult(
        "remote",
        "peerFilesResolve",
        { ...where, links: part.map(({ link }) => link) },
        { signal },
      ).then(
        (result) => {
          if (!result.ok) {
            const failure = new LinkGrantError(result.message, failureKind(result));
            for (const one of part) one.reject(failure);
            return;
          }
          part.forEach((one, i) => {
            one.resolve(result.value.found[i] ?? null);
          });
        },
        (error: unknown) => {
          for (const one of part) one.reject(error);
        },
      );
    }
  };
  return (link: LinkedFile) =>
    new Promise<LinkFound>((resolve, reject) => {
      if (queue.length === 0) queueMicrotask(flush);
      queue.push({ link, resolve, reject });
    });
}

export function failureKind(result: { kind: string }): string {
  const code = (result as { code?: unknown }).code;
  return typeof code === "string" ? code : result.kind;
}
