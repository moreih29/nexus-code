import { createRequire } from "node:module";

export type Sodium = typeof import("libsodium-wrappers-sumo");

export function sodiumFrom(load: () => Promise<Sodium>): () => Promise<Sodium> {
  let loading: Promise<Sodium> | null = null;
  return () => {
    loading ??= load().catch((error: unknown) => {
      loading = null;
      throw error;
    });
    return loading;
  };
}

export const sodium = sodiumFrom(async () => {
  const lib = createRequire(import.meta.url)("libsodium-wrappers-sumo") as Sodium;
  await lib.ready;
  return lib;
});
