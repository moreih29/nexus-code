import type { NoteSaveChange } from "../../../shared/notes/types";
import { defaultTimerScheduler, type TimerScheduler } from "../../../shared/util/timer-scheduler";
import { failureKind } from "./document-sync";

const SAVE_DELAY_MS = 500;
export const SAVE_RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000] as const;

export type NoteSaveState = "saved" | "saving" | "error";

export function createNoteAutoSave(
  save: (change: NoteSaveChange) => Promise<unknown>,
  setState: (state: NoteSaveState) => void,
  scheduler: TimerScheduler = defaultTimerScheduler,
) {
  let pending: NoteSaveChange = {};
  let timer: unknown;
  let writing: Promise<boolean> | undefined;
  let discardCount = 0;
  let failures = 0;
  let whenSaved: (() => void) | undefined;

  function settled(): void {
    failures = 0;
    whenSaved?.();
    whenSaved = undefined;
  }

  function clearTimer(): void {
    if (timer === undefined) return;
    scheduler.clearTimeout(timer);
    timer = undefined;
  }

  async function savePending(): Promise<boolean> {
    setState("saving");
    while (hasPending()) {
      const change = pending;
      const revision = discardCount;
      pending = {};
      try {
        await save(change);
      } catch (error) {
        setState("error");
        if (revision !== discardCount) return false;
        if (failureKind(error) === "not-found") {
          pending = {};
          settled();
          return false;
        }
        pending = { ...change, ...pending };
        const wait = SAVE_RETRY_MS[Math.min(failures++, SAVE_RETRY_MS.length - 1)];
        clearTimer();
        timer = scheduler.setTimeout(() => void flush(), wait);
        return false;
      }
      clearTimer();
    }
    setState("saved");
    settled();
    return true;
  }

  function hasPending(): boolean {
    return pending.title !== undefined || pending.doc !== undefined;
  }

  function flush(): Promise<boolean> {
    clearTimer();
    if (writing) return writing.then((saved) => saved && flush());
    if (!hasPending()) return Promise.resolve(true);
    writing = savePending().finally(() => {
      writing = undefined;
    });
    return writing;
  }

  return {
    schedule(change: NoteSaveChange): void {
      pending = { ...pending, ...change };
      clearTimer();
      timer = scheduler.setTimeout(() => void flush(), SAVE_DELAY_MS);
    },
    flush,
    leave(done: () => void): void {
      whenSaved = done;
      void flush().then((saved) => saved && settled());
    },
    titlePending: () => pending.title !== undefined,
    dropDoc(): void {
      const { title } = pending;
      pending = title === undefined ? {} : { title };
    },
    discard(): void {
      discardCount++;
      pending = {};
      clearTimer();
      settled();
    },
  };
}

const noteSaves = new Set<{ flush: () => Promise<boolean> }>();

export function registerNoteSave(flush: () => Promise<boolean>): () => void {
  const entry = { flush };
  noteSaves.add(entry);
  return () => {
    noteSaves.delete(entry);
  };
}

export async function flushPendingNoteSaves(): Promise<boolean> {
  const results = await Promise.allSettled(Array.from(noteSaves, async ({ flush }) => flush()));
  return results.every((result) => result.status === "fulfilled" && result.value);
}
