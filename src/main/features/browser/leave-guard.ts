import type { WebContents } from "electron";

export interface LeaveAsk {
  readonly url: string;
  readonly retry?: () => void;
}

interface LeaveState {
  attempt?: () => void;
  asked?: LeaveAsk;
  allowed: boolean;
  readonly listeners: Set<(ask: LeaveAsk | null) => void>;
}

const states = new WeakMap<WebContents, LeaveState>();

function settle(state: LeaveState, ask: LeaveAsk | null): void {
  if (!ask && !state.asked) return;
  state.asked = ask ?? undefined;
  for (const listener of [...state.listeners]) listener(ask);
}

export function guardLeaving(contents: WebContents): void {
  const state: LeaveState = { allowed: false, listeners: new Set() };
  states.set(contents, state);
  contents.on("will-prevent-unload", (event) => {
    const { attempt } = state;
    state.attempt = undefined;
    if (state.allowed) {
      state.allowed = false;
      event.preventDefault();
      return;
    }
    settle(state, { url: contents.getURL(), ...(attempt ? { retry: attempt } : {}) });
  });
  contents.on("did-start-navigation", (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    state.attempt = undefined;
    state.allowed = false;
    settle(state, null);
  });
}

export function attemptLeave(contents: WebContents, attempt: () => void): void {
  const state = states.get(contents);
  if (state) {
    settle(state, null);
    state.attempt = attempt;
  }
}

export function leaveAsk(contents: WebContents): LeaveAsk | undefined {
  return states.get(contents)?.asked;
}

export function answerLeave(contents: WebContents, leave: boolean): void {
  const state = states.get(contents);
  const ask = state?.asked;
  if (!state || !ask) return;
  settle(state, null);
  if (!leave) return;
  state.allowed = true;
  ask.retry?.();
}

export function onLeaveAsk(
  contents: WebContents,
  listener: (ask: LeaveAsk | null) => void,
): () => void {
  const listeners = states.get(contents)?.listeners;
  listeners?.add(listener);
  return () => listeners?.delete(listener);
}
