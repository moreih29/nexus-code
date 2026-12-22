export function useMemoryLocalStorage(): { kept: Map<string, string>; restore(): void } {
  const kept = new Map<string, string>();
  const previous = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
    removeItem: (name: string) => void kept.delete(name),
  } as unknown as Storage;
  return {
    kept,
    restore: () => {
      globalThis.localStorage = previous;
    },
  };
}
