import { useEffect, useRef } from "react";
import { GIT_FACTS_REFRESH_MS, type GitFacts, gitFactsOf } from "../../../shared/git/facts";
import type { GitStatus } from "../../../shared/git/types";
import type { GitChangeStats } from "../../../shared/git/types-operations";
import { createLogger } from "../../../shared/log/renderer";
import type { TabActivity, TerminalWait } from "../../../shared/sessions/agent-state";
import { useChangedState } from "../../hooks/use-changed-state";
import { ipcCallResult } from "../../ipc/client";
import { useClaudeStatusStore } from "../../state/stores/claude-status";
import { useSessionSeenStore } from "../../state/stores/session-seen";
import { useTabsStore } from "../../state/stores/tabs";
import { selectIsWorkspaceOnline, useWorkspacesStore } from "../../state/stores/workspaces";
import { useChatStore } from "../chat/store";
import { type ActivityByKey, activityMap, sameActivityMap } from "./agents";
import { activityByKey, buildFamily, type SessionFamily, sameActivity, sameFamily } from "./model";
import { viewingKey } from "./viewing";

const log = createLogger("agent-sessions");

const ACTIVITY_POLL_MS = 1_000;
const CLAUDE_ACTIVITY_POLL_MS = 1_000;
const WAITS_POLL_MS = 1_000;
const CHANGES_POLL_MS = 5_000;

export function startPolling(
  read: (isLatest: () => boolean) => Promise<void>,
  everyMs: number,
): () => void {
  let stopped = false;
  let reading = false;
  let sequence = 0;
  const tick = async (): Promise<void> => {
    if (stopped || reading) return;
    reading = true;
    const mine = ++sequence;
    try {
      await read(() => !stopped && mine === sequence);
    } catch (failure) {
      log.warn(`poll failed: ${(failure as Error).message}`);
    } finally {
      reading = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), everyMs);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function useTerminalWaits(enabled: boolean): readonly TerminalWait[] {
  const [waits, setWaits] = useChangedState<readonly TerminalWait[]>([], sameJson);
  useEffect(() => {
    if (!enabled) return;
    return startPolling(async (isLatest) => {
      const result = await ipcCallResult("cli", "waits", {});
      if (isLatest() && result.ok) {
        setWaits(result.value);
      }
    }, WAITS_POLL_MS);
  }, [enabled, setWaits]);
  return waits;
}

export function useSessionActivity(
  workspaceIds: readonly string[],
  enabled: boolean,
): ActivityByKey {
  const ids = workspaceIds.join(",");
  const [activity, setActivity] = useChangedState<ActivityByKey>(() => new Map(), sameActivityMap);
  useEffect(() => {
    if (!enabled || ids === "") return;
    return startPolling(async (isLatest) => {
      const result = await ipcCallResult("claude", "activity", { workspaceIds: ids.split(",") });
      if (isLatest() && result.ok) {
        setActivity(activityMap(result.value));
      }
    }, CLAUDE_ACTIVITY_POLL_MS);
  }, [ids, enabled, setActivity]);
  return activity;
}

function familyNow(
  workspaceId: string,
  activity: ReadonlyMap<string, TabActivity>,
): SessionFamily | null {
  return buildFamily({
    workspaces: useWorkspacesStore.getState().workspaces,
    workspaceId,
    tabsByWorkspace: useTabsStore.getState().byWorkspace,
    claudeByWorkspace: useClaudeStatusStore.getState().byWorkspace,
    activity,
    now: Date.now(),
    seenByWorkspace: useSessionSeenStore.getState().byWorkspace,
    chats: useChatStore.getState().tabs,
    viewing: viewingKey(),
  });
}

export function useSessionFamily(workspaceId: string, visible: boolean): SessionFamily | null {
  const activity = useRef<ReadonlyMap<string, TabActivity>>(new Map());
  const [family, setFamily] = useChangedState(
    () => familyNow(workspaceId, activity.current),
    sameFamily,
  );
  useEffect(() => {
    if (!visible) return;
    const update = (): void => {
      const next = familyNow(workspaceId, activity.current);
      setFamily(next);
    };
    const stops = [
      useWorkspacesStore.subscribe(update),
      useTabsStore.subscribe(update),
      useClaudeStatusStore.subscribe(update),
      useSessionSeenStore.subscribe(update),
      useChatStore.subscribe(update),
      startPolling(async (isLatest) => {
        const result = await ipcCallResult("cli", "activity", {});
        if (!isLatest()) return;
        if (result.ok) {
          const next = activityByKey(result.value);
          if (!sameActivity(activity.current, next)) activity.current = next;
        }
        update();
      }, ACTIVITY_POLL_MS),
    ];
    update();
    return () => {
      for (const stop of stops) stop();
    };
  }, [workspaceId, visible, setFamily]);
  return family;
}

export interface ChangedFile {
  readonly relPath: string;
  readonly code: string;
}

export interface WorktreeChanges {
  readonly branch: string | undefined;
  readonly files: readonly ChangedFile[];
}

function changesOf(status: GitStatus): WorktreeChanges {
  const files = new Map<string, ChangedFile>();
  for (const entry of [...status.merge, ...status.staged, ...status.working]) {
    if (files.has(entry.relPath)) continue;
    const code = entry.conflictType ? "U" : (entry.xy.replace(/[ .]/g, "")[0] ?? "M");
    files.set(entry.relPath, { relPath: entry.relPath, code });
  }
  for (const entry of status.untracked) {
    if (!files.has(entry.relPath)) files.set(entry.relPath, { relPath: entry.relPath, code: "?" });
  }
  return { branch: status.branch?.current || undefined, files: [...files.values()] };
}

export function mergeReads<T>(
  prev: ReadonlyMap<string, T>,
  reads: readonly (readonly [string, T | undefined])[],
): ReadonlyMap<string, T> {
  const next = new Map<string, T>();
  for (const [id, read] of reads) {
    const kept = read ?? prev.get(id);
    if (kept) next.set(id, kept);
  }
  return next;
}

export function useChangeStats(
  workspaceId: string,
  base: string | undefined,
  visible: boolean,
): GitChangeStats | undefined {
  const online = useWorkspacesStore((s) => selectIsWorkspaceOnline(s, workspaceId));
  const [read, setRead] = useChangedState<{ key: string; stats: GitChangeStats } | undefined>(
    undefined,
    (was, next) => was?.key === next?.key && sameJson(was?.stats, next?.stats),
  );
  const key = `${workspaceId}:${base ?? ""}`;
  useEffect(() => {
    if (!visible || !online) return;
    const readKey = `${workspaceId}:${base ?? ""}`;
    return startPolling(async (isLatest) => {
      const result = await ipcCallResult("git", "getChangeStats", {
        workspaceId,
        ...(base ? { base } : {}),
      }).catch(() => null);
      if (!result?.ok || !isLatest()) return;
      setRead({ key: readKey, stats: result.value });
    }, CHANGES_POLL_MS);
  }, [workspaceId, base, online, visible, setRead]);
  return online && read?.key === key ? read.stats : undefined;
}

function useGitStatuses<T>(
  workspaceIds: readonly string[],
  visible: boolean,
  everyMs: number,
  read: (status: GitStatus) => T,
): ReadonlyMap<string, T> {
  const online = useWorkspacesStore((s) =>
    workspaceIds.filter((id) => selectIsWorkspaceOnline(s, id)).join(","),
  );
  const [known, setKnown] = useChangedState<ReadonlyMap<string, T>>(
    () => new Map(),
    (was, next) => sameJson([...was], [...next]),
  );
  useEffect(() => {
    if (!visible || online === "") return;
    const ids = online.split(",");
    return startPolling(async (isLatest) => {
      const results = await Promise.all(
        ids.map(async (id) => {
          const result = await ipcCallResult("git", "getStatus", { workspaceId: id }).catch(
            () => null,
          );
          return [id, result?.ok ? read(result.value) : undefined] as const;
        }),
      );
      if (isLatest()) setKnown((prev) => mergeReads(prev, results));
    }, everyMs);
  }, [online, visible, everyMs, read, setKnown]);
  return known;
}

export function useWorktreeChanges(
  workspaceIds: readonly string[],
  visible: boolean,
): ReadonlyMap<string, WorktreeChanges> {
  return useGitStatuses(workspaceIds, visible, CHANGES_POLL_MS, changesOf);
}

export function useGitFacts(
  workspaceIds: readonly string[],
  visible: boolean,
): ReadonlyMap<string, GitFacts> {
  return useGitStatuses(workspaceIds, visible, GIT_FACTS_REFRESH_MS, gitFactsOf);
}
