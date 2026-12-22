import { createLogger } from "../../shared/log/renderer";
import { defaultTimerScheduler, type TimerScheduler } from "../../shared/util/timer-scheduler";

const DATABASE = "kept-work";
const STORE = "kept";
const WRITE_DELAY_MS = 500;
const LOAD_WITHIN_MS = 1500;

const log = createLogger("kept-work");

export type KeptKind = "queue" | "draft" | "peer-draft" | "buffer";

export interface KeptStorage {
  read(): Promise<[key: string, value: unknown][]>;
  write(changes: ReadonlyMap<string, unknown>): Promise<void>;
}

const settled = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

function indexedDbStorage(): KeptStorage {
  let opening: Promise<IDBDatabase> | undefined;
  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      settled(request).then(resolve, reject);
    }).catch((error: unknown) => {
      opening = undefined;
      throw error;
    });
    return opening;
  };
  return {
    async read() {
      const store = (await open()).transaction(STORE).objectStore(STORE);
      const [keys, values] = await Promise.all([
        settled(store.getAllKeys()),
        settled(store.getAll()),
      ]);
      return keys.map((key, i) => [String(key), values[i]]);
    },
    async write(changes) {
      const transaction = (await open()).transaction(STORE, "readwrite", { durability: "strict" });
      const done = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
      const store = transaction.objectStore(STORE);
      for (const [key, value] of changes) {
        if (value === undefined) store.delete(key);
        else store.put(value, key);
      }
      await done;
    },
  };
}

export function createKeptWork(
  storage: KeptStorage,
  scheduler: TimerScheduler = defaultTimerScheduler,
) {
  const kept = new Map<string, unknown>();
  const pending = new Map<string, () => unknown>();
  let timer: unknown;
  let writing: Promise<unknown> = Promise.resolve();

  const keyOf = (kind: KeptKind, id: string) => `${kind}:${id}`;

  function settlePending(key: string): void {
    const read = pending.get(key);
    if (!read) return;
    const value = read();
    if (value === undefined) kept.delete(key);
    else kept.set(key, value);
  }

  async function write(changes: ReadonlyMap<string, unknown>): Promise<void> {
    try {
      await storage.write(changes);
    } catch (error) {
      if (changes.size === 1) {
        log.warn(`unsent or unsaved work was not kept (${[...changes.keys()]}): ${String(error)}`);
        return;
      }
      for (const change of changes) await write(new Map([change]));
    }
  }

  function flush(): Promise<unknown> {
    if (timer !== undefined) scheduler.clearTimeout(timer);
    timer = undefined;
    if (pending.size === 0) return writing;
    const keys = [...pending.keys()];
    keys.forEach(settlePending);
    pending.clear();
    const changes = new Map(keys.map((key) => [key, kept.get(key)]));
    writing = writing.then(() => write(changes));
    return writing;
  }

  return {
    flush,
    async load(): Promise<void> {
      const reading = storage.read().then((entries) => {
        for (const [key, value] of entries) if (!pending.has(key)) kept.set(key, value);
      });
      const late = new Promise<void>((resolve) => setTimeout(resolve, LOAD_WITHIN_MS));
      await Promise.race([reading, late]).catch((error: unknown) =>
        log.warn(`work kept from the last run was not read: ${String(error)}`),
      );
    },
    keep(kind: KeptKind, id: string, read: () => unknown): void {
      pending.set(keyOf(kind, id), read);
      timer ??= scheduler.setTimeout(() => void flush(), WRITE_DELAY_MS);
    },
    forget(kind: KeptKind, id: string): void {
      const key = keyOf(kind, id);
      if (!kept.has(key) && !pending.has(key)) return;
      this.keep(kind, id, () => undefined);
    },
    get(kind: KeptKind, id: string): unknown {
      const key = keyOf(kind, id);
      settlePending(key);
      return kept.get(key);
    },
    all(kind: KeptKind): [id: string, value: unknown][] {
      const prefix = keyOf(kind, "");
      for (const key of pending.keys()) settlePending(key);
      return [...kept]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key.slice(prefix.length), value]);
    },
  };
}

export type KeptWork = ReturnType<typeof createKeptWork>;

export const keptWork = createKeptWork(indexedDbStorage());
