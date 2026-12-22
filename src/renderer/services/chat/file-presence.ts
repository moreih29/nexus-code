import { useEffect, useRef } from "react";
import { ipcCallResult } from "@/ipc/client";
import {
  isAbsoluteOutsidePath,
  isAutoMountPath,
  isDevicePath,
  isDrivePath,
  isNetworkOrDevicePath,
} from "../../../shared/fs/outside-url";
import { isUnder } from "../../../shared/fs/relative-path";
import { useChangedState } from "../../hooks/use-changed-state";
import { lastImageVersion, localImageVersionKey } from "../editor/preview/image-version-cache";
import { useChatFiles } from "./chat-files";

const FRESH_MS = 30_000;
const MAX_LOOKUPS = 32;
const RETRY_AFTER_MS = [250, 1000];

export type FileLookup = (workspaceId: string, relPath: string) => Promise<boolean | null>;

const DEFINITE_ERRORS: ReadonlySet<string> = new Set(["fs-error", "invalid-args", "cancelled"]);

const lookUpInWorkspace: FileLookup = async (workspaceId, relPath) => {
  if (isAbsoluteOutsidePath(relPath)) {
    const there = await ipcCallResult("fs", "outsideExists", {
      workspaceId,
      absolutePath: relPath,
    }).catch(() => null);
    return there?.ok ? there.value : null;
  }
  const stat = await ipcCallResult("fs", "stat", { workspaceId, relPath }).catch(() => null);
  if (stat?.ok) return stat.value.type !== "dir";
  return stat && DEFINITE_ERRORS.has(stat.kind) ? false : null;
};

export function lookupPath(path: string, root: string): string | null {
  if (!root || !isUnder(path, root)) return null;
  const base = root.replace(/[\\/]+$/, "");
  return path.length > base.length ? path.slice(base.length + 1) : null;
}

function outsidePathToLookUp(path: string, root: string): string | null {
  if (isNetworkOrDevicePath(path)) return null;
  if (!root || !isAbsoluteOutsidePath(path) || isUnder(path, root)) return null;
  if ((isDrivePath(root) || isNetworkOrDevicePath(root)) && !isDrivePath(path)) return null;
  return path;
}

export function pathToLookUp(path: string, root: string): string | null {
  if (isDevicePath(path)) return null;
  const relPath = lookupPath(path, root);
  if (relPath !== null) return relPath;
  const outside = outsidePathToLookUp(path, root);
  return outside !== null && !isAutoMountPath(outside) ? outside : null;
}

export function isUnknownFile(path: string, root: string): boolean {
  return (
    !isDevicePath(path) &&
    lookupPath(path, root) === null &&
    outsidePathToLookUp(path, root) !== null &&
    isAutoMountPath(path)
  );
}

const EMPTY_PATHS: ReadonlySet<string> = new Set();

export function createFilePresence(
  lookUp: FileLookup = lookUpInWorkspace,
  now: () => number = Date.now,
  retryAfter: readonly number[] = RETRY_AFTER_MS,
) {
  const found = new Map<string, number>();
  const asking = new Map<string, Promise<boolean | null>>();
  const waiting: (() => void)[] = [];
  let going = 0;
  const inTurn = async (workspaceId: string, relPath: string): Promise<boolean | null> => {
    if (going >= MAX_LOOKUPS) await new Promise<void>((resolve) => waiting.push(resolve));
    else going++;
    try {
      return await lookUp(workspaceId, relPath).catch(() => null);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else going--;
    }
  };
  const ask = async (workspaceId: string, relPath: string): Promise<boolean | null> => {
    let there = await inTurn(workspaceId, relPath);
    for (const delay of retryAfter) {
      if (there !== null) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
      there = await inTurn(workspaceId, relPath);
    }
    return there;
  };
  return {
    known(workspaceId: string, path: string): true | undefined {
      const at = found.get(`${workspaceId}\u0000${path}`);
      return at !== undefined && now() - at < FRESH_MS ? true : undefined;
    },
    async isThere(workspaceId: string, root: string, path: string): Promise<boolean | null> {
      const key = `${workspaceId}\u0000${path}`;
      const fresh = this.known(workspaceId, path);
      if (fresh !== undefined) return fresh;
      const relPath = pathToLookUp(path, root);
      if (relPath === null) return false;
      let pending = asking.get(key);
      if (!pending) {
        pending = ask(workspaceId, relPath).then((there) => {
          if (there) found.set(key, now());
          else if (there === false) found.delete(key);
          asking.delete(key);
          return there;
        });
        asking.set(key, pending);
      }
      return pending;
    },
  };
}

type Presence = Pick<ReturnType<typeof createFilePresence>, "isThere">;

async function pathsAnswering(
  presence: Presence,
  workspaceId: string,
  root: string,
  paths: readonly string[],
  wanted: (there: boolean | null, path: string) => boolean,
): Promise<ReadonlySet<string>> {
  const answers = await Promise.all(paths.map((path) => presence.isThere(workspaceId, root, path)));
  return new Set(paths.filter((path, index) => wanted(answers[index] ?? null, path)));
}

export function filesFound(
  presence: Presence,
  workspaceId: string,
  root: string,
  paths: readonly string[],
  shown: ReadonlySet<string> = EMPTY_PATHS,
): Promise<ReadonlySet<string>> {
  return pathsAnswering(
    presence,
    workspaceId,
    root,
    paths,
    (there, path) => there ?? shown.has(path),
  );
}

export async function filesGone(
  presence: Presence,
  workspaceId: string,
  root: string,
  paths: readonly string[],
): Promise<ReadonlySet<string>> {
  const looked = paths.filter((path) => pathToLookUp(path, root) !== null);
  return pathsAnswering(presence, workspaceId, root, looked, (there) => there === false);
}

const presence = createFilePresence();

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...b].every((path) => a.has(path));
}

export function filesThere(
  workspaceId: string,
  root: string,
  paths: readonly string[],
  shown?: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  return filesFound(presence, workspaceId, root, paths, shown);
}

export function useFoundFiles(
  workspaceId: string,
  root: string,
  paths: readonly string[],
  recheck: unknown = null,
): ReadonlySet<string> {
  const key = paths.join("\n");
  const files = useChatFiles();
  const scope = files ? (files.access?.scope ?? null) : undefined;
  const [found, setFound] = useChangedState<{ scope: typeof scope; paths: ReadonlySet<string> }>(
    () => ({
      scope,
      paths: new Set(
        paths.filter((path) => {
          if (files) return files.knownPicture?.(path) !== undefined || files.knownThere?.(path);
          if (presence.known(workspaceId, path)) return true;
          const relPath = pathToLookUp(path, root);
          return relPath !== null && lastImageVersion(localImageVersionKey(workspaceId, relPath));
        }),
      ),
    }),
    (was, next) => was.scope === next.scope && sameSet(was.paths, next.paths),
  );
  if (found.scope !== scope) setFound({ scope, paths: EMPTY_PATHS });
  const shown = useRef(found.paths);
  shown.current = found.scope === scope ? found.paths : EMPTY_PATHS;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `recheck` only says when to look again
  useEffect(() => {
    const signal = files?.access?.signal;
    if (files && (!signal || signal.aborted)) return;
    let live = true;
    const wanted = key === "" ? [] : key.split("\n");
    const looked = files
      ? files.there(wanted, shown.current)
      : filesThere(workspaceId, root, wanted, shown.current);
    void looked.then((next) => {
      if (!live || signal?.aborted) return;
      setFound({ scope, paths: next });
    });
    return () => {
      live = false;
    };
  }, [workspaceId, root, key, recheck, files, scope]);
  return found.scope === scope ? found.paths : EMPTY_PATHS;
}

export function useGoneFiles(
  workspaceId: string,
  root: string,
  paths: readonly string[],
): ReadonlySet<string> {
  const key = paths.join("\n");
  const [gone, setGone] = useChangedState<ReadonlySet<string>>(EMPTY_PATHS, sameSet);
  useEffect(() => {
    let live = true;
    const wanted = key === "" ? [] : key.split("\n");
    void filesGone(presence, workspaceId, root, wanted).then((next) => {
      if (live) setGone(next);
    });
    return () => {
      live = false;
    };
  }, [workspaceId, root, key, setGone]);
  return gone;
}
