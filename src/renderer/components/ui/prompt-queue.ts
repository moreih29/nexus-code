import { useEffect, useRef, useSyncExternalStore } from "react";
import { createListenerBus } from "../../../shared/util/listener-bus";

export const MOUNT_CLICK_GRACE_MS = 120;

interface Pending<Request, Answer> {
  request: Request;
  resolve: (answer: Answer) => void;
}

export interface PromptQueue<Request, Answer> {
  ask(request: Request, signal?: AbortSignal): Promise<Answer>;
  answer(answer: Answer): void;
  dismiss(shown: Request | null): void;
  withdraw(matches: (request: Request) => boolean): void;
  useActive(): Request | null;
  useShown(): Request | null;
}

export function createPromptQueue<Request extends object, Answer>(
  unanswered: Answer,
): PromptQueue<Request, Answer> {
  let queue: Pending<Request, Answer>[] = [];
  const bus = createListenerBus();
  const active = (): Request | null => queue[0]?.request ?? null;
  let last: Request | null = null;
  const shown = (): Request | null => {
    last = active() ?? last;
    return last;
  };

  function withdrawPending(gone: (pending: Pending<Request, Answer>) => boolean): void {
    const leaving = queue.filter(gone);
    if (leaving.length === 0) return;
    queue = queue.filter((pending) => !leaving.includes(pending));
    for (const pending of leaving) pending.resolve(unanswered);
    bus.notify();
  }

  function answer(value: Answer): void {
    const head = queue[0];
    if (!head) return;
    queue = queue.slice(1);
    head.resolve(value);
    bus.notify();
  }

  return {
    ask(request, signal) {
      return new Promise((resolve) => {
        if (signal?.aborted) {
          resolve(unanswered);
          return;
        }
        const pending = { request, resolve };
        signal?.addEventListener("abort", () => withdrawPending((queued) => queued === pending), {
          once: true,
        });
        queue.push(pending);
        bus.notify();
      });
    },
    answer,
    dismiss(shown) {
      if (shown !== null && active() === shown) answer(unanswered);
    },
    withdraw(matches) {
      withdrawPending((pending) => matches(pending.request));
    },
    useActive() {
      return useSyncExternalStore(bus.subscribe, active);
    },
    useShown() {
      return useSyncExternalStore(bus.subscribe, shown);
    },
  };
}

export function useResidualKeyboardClick(shown: unknown): (event: React.MouseEvent) => boolean {
  const shownAt = useRef(0);
  useEffect(() => {
    if (shown !== null) shownAt.current = performance.now();
  }, [shown]);
  return (event) =>
    event.detail === 0 && performance.now() - shownAt.current < MOUNT_CLICK_GRACE_MS;
}
