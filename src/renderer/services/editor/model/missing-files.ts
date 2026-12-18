const missing = new Set<string>();
const listeners = new Map<string, Set<() => void>>();

export function isMissingOnDisk(cacheUri: string): boolean {
  return missing.has(cacheUri);
}

export function setMissingOnDisk(cacheUri: string, gone: boolean): void {
  if (missing.has(cacheUri) === gone) return;
  if (gone) missing.add(cacheUri);
  else missing.delete(cacheUri);
  for (const listener of listeners.get(cacheUri) ?? []) listener();
}

export function subscribeMissingOnDisk(cacheUri: string, listener: () => void): () => void {
  const set = listeners.get(cacheUri) ?? new Set();
  listeners.set(cacheUri, set);
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(cacheUri);
  };
}
