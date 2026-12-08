import { createKeyedListenerBus } from "../../../shared/util/listener-bus";

export interface ReadAccess {
  id: number;
  cacheId: number;
  scopeId: number;
  signal: AbortSignal;
  grants: boolean;
}

export interface PeerAccess {
  scopeId: number;
  read: ReadAccess | null;
  grants: boolean;
}

export interface CacheLimits<T> {
  entries: number;
  bytes: number;
  freshMs?: number;
  scope?: (access: ReadAccess) => number;
  size(value: T): number;
  revalidate?: boolean;
}

export const MAX_ACTIVE = 64;
export const MAX_WAITING = 256;

export function peerReads<T>(limits?: CacheLimits<T>, maxActive = MAX_ACTIVE) {
  const cached = new Map<string, { scope: number; value: T; bytes: number; until: number }>();
  const pending = new Map<string, Promise<T>>();
  const waiting = new Map<
    string,
    { access: ReadAccess; start(): void; reject(reason: unknown): void }
  >();
  let active = 0;
  const results = createKeyedListenerBus<string, T | null>();
  let bytes = 0;

  function drop(key: string) {
    const item = cached.get(key);
    if (!item) return;
    bytes -= item.bytes;
    cached.delete(key);
  }

  function hit(key: string, now: number): T | undefined {
    const item = cached.get(key);
    if (!item) return undefined;
    drop(key);
    if (item.until <= now) return undefined;
    cached.set(key, item);
    bytes += item.bytes;
    return item.value;
  }

  const scoped = (access: ReadAccess, key: string) => `${access.id}:${key}`;
  return {
    peek(access: ReadAccess | null, key: string, stale = false) {
      if (!access || access.signal.aborted) return undefined;
      const scope = limits?.scope?.(access) ?? access.cacheId;
      const item = cached.get(`${scope}:${key}`);
      return item && (stale || item.until > Date.now()) ? item.value : undefined;
    },
    subscribe(access: ReadAccess | null, key: string, listener: (value: T | null) => void) {
      return access && !access.signal.aborted
        ? results.subscribe(scoped(access, key), listener)
        : () => {};
    },
    revoke(access: ReadAccess) {
      for (const [key, job] of waiting) {
        if (job.access === access) {
          waiting.delete(key);
          job.reject(access.signal.reason);
        }
      }
    },
    clear(scope: number) {
      for (const [key, item] of cached) {
        if (item.scope === scope) drop(key);
      }
    },
    async read(
      access: ReadAccess | null,
      key: string,
      load: (signal: AbortSignal, known: T | undefined) => Promise<T>,
      recheckPending = false,
    ): Promise<T> {
      if (!access || access.signal.aborted) throw new Error("peer connection unavailable");
      const slot = scoped(access, key);
      const scope = limits?.scope?.(access) ?? access.cacheId;
      const cacheKey = `${scope}:${key}`;
      if (!limits?.revalidate) {
        const value = hit(cacheKey, Date.now());
        if (value !== undefined) return value;
      }
      const existing = pending.get(slot);
      if (existing) {
        if (!recheckPending) return existing;
        await existing.catch(() => {});
        return this.read(access, key, load);
      }
      if (waiting.size >= MAX_WAITING) throw new Error("too many peer chat reads");

      const run = async () => {
        try {
          access.signal.throwIfAborted();
          const next = await load(access.signal, hit(cacheKey, Date.now()));
          access.signal.throwIfAborted();
          if (limits) {
            drop(cacheKey);
            const weight = 2 * cacheKey.length + limits.size(next);
            if (weight <= limits.bytes) {
              cached.set(cacheKey, {
                scope,
                value: next,
                bytes: weight,
                until: Date.now() + (limits.freshMs ?? Infinity),
              });
              bytes += weight;
              for (const [old] of cached) {
                if (bytes <= limits.bytes && cached.size <= limits.entries) break;
                drop(old);
              }
            }
          }
          results.notify(slot, next);
          return next;
        } catch (error) {
          if (!access.signal.aborted) {
            drop(cacheKey);
            results.notify(slot, null);
          }
          throw error;
        } finally {
          active--;
          const queued = waiting.entries().next().value;
          if (queued) {
            const [queuedKey, job] = queued;
            waiting.delete(queuedKey);
            job.start();
          }
        }
      };
      const request = new Promise<T>((resolve, reject) => {
        const start = () => {
          active++;
          Promise.resolve().then(run).then(resolve, reject);
        };
        if (active < maxActive) start();
        else waiting.set(slot, { access, start, reject });
      }).finally(() => pending.delete(slot));
      pending.set(slot, request);
      return request;
    },
  };
}

export function base64Bytes(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}
