import { useMemo } from "react";
import { create } from "zustand";
import type { PermissionAsk } from "../../../shared/claude/activity";

export const ANSWERED_HIDE_MS = 4_000;

export type AnsweredKeys = ReadonlySet<string>;

interface AnsweredAsksState {
  keys: AnsweredKeys;
}

export const useAnsweredAsksStore = create<AnsweredAsksState>(() => ({ keys: new Set() }));

const timers = new Map<string, ReturnType<typeof setTimeout>>();

interface SessionRef {
  workspaceId: string;
  tabId: string;
}

function keyOf(session: SessionRef, askId: string): string {
  return `${session.workspaceId}|${session.tabId}|${askId}`;
}

function setKeys(change: (keys: Set<string>) => void): void {
  useAnsweredAsksStore.setState((state) => {
    const keys = new Set(state.keys);
    change(keys);
    return { keys };
  });
}

export function markAnswered(
  session: SessionRef,
  askId: string,
  hideMs: number = ANSWERED_HIDE_MS,
): void {
  const key = keyOf(session, askId);
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      setKeys((keys) => keys.delete(key));
    }, hideMs),
  );
  setKeys((keys) => keys.add(key));
}

export function unansweredAsks(
  session: SessionRef,
  asks: readonly PermissionAsk[],
  answered: AnsweredKeys,
): readonly PermissionAsk[] {
  if (answered.size === 0) return asks;
  return asks.filter((ask) => !answered.has(keyOf(session, ask.id)));
}

export function useAnswered(session: SessionRef, askId: string | undefined): boolean {
  return useAnsweredAsksStore((s) => askId !== undefined && s.keys.has(keyOf(session, askId)));
}

export function useUnansweredAsks(
  session: SessionRef,
  asks: readonly PermissionAsk[],
): readonly PermissionAsk[] {
  const answered = useAnsweredAsksStore((s) => s.keys);
  const { workspaceId, tabId } = session;
  return useMemo(
    () => unansweredAsks({ workspaceId, tabId }, asks, answered),
    [workspaceId, tabId, asks, answered],
  );
}

export function resetAnsweredAsks(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  useAnsweredAsksStore.setState({ keys: new Set() });
}
