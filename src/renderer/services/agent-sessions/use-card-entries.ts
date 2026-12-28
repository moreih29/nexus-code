import { useMemo, useRef } from "react";
import { useShallow } from "zustand/shallow";
import type { ClaudeStatus, StatusEntry } from "../../../shared/claude/status";
import { useSessionSeenStore } from "../../state/stores/session-seen";
import { useTabsStore } from "../../state/stores/tabs";
import { useChatStore } from "../chat/store";
import type { ActivityByKey } from "./agents";
import { type AnsweredKeys, unansweredAsks, useAnsweredAsksStore } from "./answered-asks";
import { chatStateOf } from "./chat-state";
import { type SessionsInput, sessionKey } from "./model";
import { waitMessage } from "./row-wait";
import { chatRowFacts, hookRowFacts } from "./rows";
import { useSessionActivity } from "./use-family";
import { useViewingKey } from "./viewing";

export type CardEntry = Pick<StatusEntry, "status" | "message" | "since">;

export function chatCardEntries(
  {
    tabsByWorkspace,
    seenByWorkspace,
    chats = {},
    viewing = null,
  }: Pick<SessionsInput, "tabsByWorkspace" | "seenByWorkspace" | "chats" | "viewing">,
  workspaceIds: readonly string[],
): ReadonlyMap<string, CardEntry> {
  const entries = new Map<string, CardEntry>();
  for (const workspaceId of workspaceIds) {
    for (const tab of Object.values(tabsByWorkspace[workspaceId] ?? {})) {
      if (tab.type !== "claude" && tab.type !== "codex") continue;
      const key = sessionKey(workspaceId, tab.id);
      const chat = chats[key];
      if (!chat) continue;
      const { wait } = chatRowFacts(chat.model);
      if (tab.type === "claude" && !wait) continue;
      const { state, since, message } = chatStateOf(
        chat,
        seenByWorkspace?.[workspaceId]?.[tab.id],
        key === viewing,
      );
      entries.set(key, {
        status: state,
        message: wait ? waitMessage(wait) : message,
        since: since ?? 0,
      });
    }
  }
  return entries;
}

export function cardEntries(
  told: readonly StatusEntry[],
  chats: ReadonlyMap<string, CardEntry>,
  activity: ActivityByKey,
  answered: AnsweredKeys,
): CardEntry[] {
  const rest = new Map(chats);
  const entries = told.map((entry): CardEntry => {
    const key = sessionKey(entry.workspaceId, entry.tabId);
    const chat = rest.get(key);
    rest.delete(key);
    if (chat) return { ...entry, message: chat.message };
    const run = entry.status === "permissionPending" ? activity.get(key) : undefined;
    const { wait } = hookRowFacts(run, unansweredAsks(entry, run?.asks ?? [], answered));
    return wait ? { ...entry, message: waitMessage(wait) } : entry;
  });
  return [...entries, ...rest.values()];
}

function sameEntries(
  a: ReadonlyMap<string, CardEntry>,
  b: ReadonlyMap<string, CardEntry>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, x] of a) {
    const y = b.get(key);
    if (!y || x.status !== y.status || x.message !== y.message || x.since !== y.since) return false;
  }
  return true;
}

export function useCardEntries(
  workspaceIds: readonly string[],
  told: readonly StatusEntry[],
  status: ClaudeStatus | null,
): readonly CardEntry[] {
  const viewing = useViewingKey();
  const tabs = useTabsStore(useShallow((s) => workspaceIds.map((id) => s.byWorkspace[id])));
  const seen = useSessionSeenStore(useShallow((s) => workspaceIds.map((id) => s.byWorkspace[id])));
  const kept = useRef<ReadonlyMap<string, CardEntry>>(new Map());
  const chats = useChatStore((s) => {
    const next = chatCardEntries(
      {
        tabsByWorkspace: Object.fromEntries(workspaceIds.map((id, i) => [id, tabs[i] ?? {}])),
        seenByWorkspace: Object.fromEntries(workspaceIds.map((id, i) => [id, seen[i] ?? {}])),
        chats: s.tabs,
        viewing,
      },
      workspaceIds,
    );
    if (!sameEntries(kept.current, next)) kept.current = next;
    return kept.current;
  });
  const activity = useSessionActivity(workspaceIds, status === "permissionPending");
  const answered = useAnsweredAsksStore((s) => s.keys);
  return useMemo(
    () => cardEntries(told, chats, activity, answered),
    [told, chats, activity, answered],
  );
}
