import { useRef, useSyncExternalStore } from "react";
import { shallow } from "zustand/shallow";
import type { PermissionAsk, SessionActivity } from "../../../shared/claude/activity";
import type { PermissionRequest } from "../chat/model";
import { chatKey, useChatStore } from "../chat/store";
import { useUnansweredAsks } from "./answered-asks";
import type { AgentSession } from "./model";
import { chatRowFacts, hookRowFacts, type RowFacts } from "./rows";

const NO_ASKS: readonly PermissionAsk[] = [];

export function useRowFacts(
  session: AgentSession,
  activity: SessionActivity | undefined,
): RowFacts {
  const key = session.kind === "terminal" ? null : chatKey(session.workspaceId, session.tabId);
  const asks = useUnansweredAsks(session, activity?.asks ?? NO_ASKS);
  const kept = useRef<RowFacts | null>(null);
  const read = (): RowFacts => {
    const chat = key === null ? undefined : useChatStore.getState().tabs[key];
    const facts =
      key === null
        ? hookRowFacts(activity, asks)
        : chat
          ? chatRowFacts(chat.model, activity)
          : hookRowFacts(undefined);
    if (kept.current && sameRowFacts(kept.current, facts)) return kept.current;
    kept.current = facts;
    return facts;
  };
  return useSyncExternalStore(key === null ? followNothing : useChatStore.subscribe, read);
}

export function useFirstPermission(session: AgentSession): PermissionRequest | undefined {
  const key = chatKey(session.workspaceId, session.tabId);
  return useChatStore((s) =>
    session.kind === "terminal" ? undefined : s.tabs[key]?.model.permissions[0],
  );
}

export function sameRowFacts(a: RowFacts, b: RowFacts): boolean {
  if (a === b) return true;
  return (
    shallow(a.wait, b.wait) &&
    shallow(a.tool, b.tool) &&
    shallow(a.todos, b.todos) &&
    a.subagents === b.subagents &&
    a.context === b.context
  );
}

function followNothing(): () => void {
  return () => {};
}
