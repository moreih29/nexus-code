import type { KeptStorage } from "../../src/renderer/services/kept-work";

export function memoryKeptStorage(entries: Iterable<[string, unknown]> = []) {
  const stored = new Map<string, unknown>(entries);
  const storage: KeptStorage = {
    read: async () => [...stored],
    async write(changes) {
      for (const [key, value] of changes) {
        if (value === undefined) stored.delete(key);
        else stored.set(key, structuredClone(value));
      }
    },
  };
  return { stored, storage };
}
