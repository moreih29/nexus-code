import type { ChatRef } from "./peer-chat";

type Listener = (since: number) => void;

const listeners = new Map<string, Set<Listener>>();

const keyOf = ({ deviceId, workspaceId, tabId }: ChatRef) =>
  JSON.stringify([deviceId, workspaceId, tabId]);

export function onPeerChatSent(ref: ChatRef, listener: Listener): () => void {
  const key = keyOf(ref);
  const set = listeners.get(key) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
    if (set.size === 0 && listeners.get(key) === set) listeners.delete(key);
  };
}

export function peerChatSent(ref: ChatRef, since: number): void {
  for (const listener of listeners.get(keyOf(ref)) ?? []) listener(since);
}

export async function sentToPeerChat<T extends { ok: boolean }>(
  ref: ChatRef,
  sent: () => Promise<T>,
): Promise<T> {
  const since = Date.now();
  const result = await sent();
  if (result.ok) peerChatSent(ref, since);
  return result;
}
