import { useCallback, useSyncExternalStore } from "react";
import type { RemoteAccountState } from "../../../shared/remote/account";
import type { RoomState } from "../../../shared/remote/room";
import { createListenerBus } from "../../../shared/util/listener-bus";
import { ipcCallResult, ipcListen } from "../../ipc/client";
import {
  attachments,
  FILE_GRANTS,
  folderNames,
  pictures,
  presence,
  resolved,
} from "./peer-media-caches";
import type { PeerAccess } from "./peer-reads";
import { peerRejoins } from "./room";

export interface WatchedPeer {
  listeners: ReturnType<typeof createListenerBus<void>>;
  connection: string | null;
  reads: string | null;
  controller?: AbortController;
  access: PeerAccess | null;
}

export const watched = new Map<string, WatchedPeer>();
export let room: RoomState | null = null;
export let nextAccess = 0;
export let stopWatching: (() => void) | undefined;

export function reset(
  peer: WatchedPeer,
  connection: string | null,
  reads: string | null = null,
  grants = false,
) {
  const previous = peer.access;
  const previousRead = previous?.read;
  const foreground = previousRead && connection === peer.connection;
  if (previousRead) {
    peer.controller?.abort();
    attachments.revoke(previousRead);
    folderNames.revoke(previousRead);
    folderNames.clear(previousRead.cacheId);
    presence.revoke(previousRead);
    presence.clear(previousRead.cacheId);
    resolved.revoke(previousRead);
    resolved.clear(previousRead.cacheId);
    pictures.revoke(previousRead);
    if (!foreground) pictures.clear(previousRead.cacheId);
  }
  const controller = connection === null ? undefined : new AbortController();
  const id = ++nextAccess;
  const keep = previous && reads !== null && peer.reads === reads;
  const scopeId = keep ? previous.scopeId : id;
  if (previous && !keep) attachments.clear(previous.scopeId);
  peer.controller = controller;
  peer.connection = connection;
  peer.reads = reads;
  const read = controller
    ? {
        id,
        cacheId: foreground ? previousRead.cacheId : id,
        scopeId,
        signal: controller.signal,
        grants,
      }
    : null;
  const kept = keep === true && previous?.grants === true;
  peer.access = reads === null ? null : { scopeId, read, grants: read ? grants : kept };
  peer.listeners.notify(undefined);
}

export function reconnecting(state: RoomState | null): boolean {
  return state?.status === "connecting" || state?.status === "waiting";
}

export function updatePeer(id: string, watcher: WatchedPeer, refresh = false) {
  if (reconnecting(room)) {
    if (watcher.connection !== null) reset(watcher, null, watcher.reads);
    return;
  }
  const peer = room?.status === "online" ? room.peers.find((p) => p.id === id) : undefined;
  const serves = peer?.serves?.slice().sort();
  const connection = peer?.online ? JSON.stringify([peerRejoins(peer), peer.schema, serves]) : null;
  const allowed = serves?.filter((method) => method === "chat.read" || method === "files");
  const reads = peer ? JSON.stringify(allowed ?? ["chat.read", "files"]) : null;
  if (
    reads !== watcher.reads ||
    connection !== watcher.connection ||
    (refresh && connection !== null)
  ) {
    reset(watcher, connection, reads, serves?.includes(FILE_GRANTS) === true);
  }
}

export function applyRoom(next: RoomState | null, refresh = false) {
  room = next;
  for (const [id, watcher] of [...watched]) {
    if (watched.get(id) === watcher) updatePeer(id, watcher, refresh);
  }
}

export function listenForAccess() {
  let live = true;
  let roomTold = false;
  let account: string | null | undefined;
  const accountId = (state: RemoteAccountState) =>
    state.status === "signed-in"
      ? JSON.stringify([state.server, state.user.id, state.device.id])
      : null;
  const offRoom = ipcListen("remote", "roomChanged", (next) => {
    roomTold = true;
    applyRoom(next);
  });
  const offAccount = ipcListen("remote", "accountChanged", (next) => {
    const id = accountId(next);
    if (id === null || (account !== undefined && account !== id)) {
      roomTold = true;
      applyRoom(null);
    }
    account = id;
  });
  const foreground = () => {
    if (document.visibilityState === "visible") applyRoom(room, true);
  };
  window.addEventListener("focus", foreground);
  document.addEventListener("visibilitychange", foreground);
  void ipcCallResult("remote", "account", undefined)
    .then((result) => {
      if (live && account === undefined && result.ok) account = accountId(result.value);
    })
    .catch(() => {});
  void ipcCallResult("remote", "room", undefined)
    .then((result) => {
      if (live && !roomTold && result.ok) applyRoom(result.value);
    })
    .catch(() => {});
  return () => {
    live = false;
    offRoom();
    offAccount();
    window.removeEventListener("focus", foreground);
    document.removeEventListener("visibilitychange", foreground);
    room = null;
  };
}

export function watchPeerChatAccess(deviceId: string, notify: () => void): () => void {
  const peer = watched.get(deviceId) ?? {
    listeners: createListenerBus(),
    connection: null,
    reads: null,
    access: null,
  };
  watched.set(deviceId, peer);
  const off = peer.listeners.subscribe(notify);
  stopWatching ??= listenForAccess();
  updatePeer(deviceId, peer);
  return () => {
    off();
    if (watched.get(deviceId) !== peer) return;
    if (peer.listeners.size === 0) {
      reset(peer, null);
      watched.delete(deviceId);
    }
    if (watched.size === 0) {
      stopWatching?.();
      stopWatching = undefined;
    }
  };
}

export function peerChatAccess(deviceId: string): PeerAccess | null {
  return watched.get(deviceId)?.access ?? null;
}

export function usePeerChatAccess(deviceId: string): PeerAccess | null {
  const subscribe = useCallback(
    (notify: () => void) => watchPeerChatAccess(deviceId, notify),
    [deviceId],
  );
  const snapshot = useCallback(() => peerChatAccess(deviceId), [deviceId]);
  return useSyncExternalStore(subscribe, snapshot);
}
