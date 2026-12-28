import type {
  RemoteSession,
  RemoteWorkspace,
  RpcParams,
} from "../../../../packages/remote-protocol/src/rpc";
import type { RoomPeer } from "../../../shared/remote/room";
import type { WorkspaceMeta } from "../../../shared/types/workspace";
import { type AgentSession, type SessionsInput, sessionKey, sessionsOf } from "./model";

export interface InboxInput extends SessionsInput {
  readonly workspaces: readonly WorkspaceMeta[];
  readonly seenByWorkspace: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly viewing: string | null;
}

export interface LocalInboxItem {
  readonly workspace: WorkspaceMeta;
  readonly session: AgentSession;
}

export interface RemoteInboxItem {
  readonly session: AgentSession;
  readonly remote: {
    readonly accountKey: string;
    readonly peer: RoomPeer;
    readonly workspace?: RemoteWorkspace;
    readonly parent?: RemoteWorkspace;
    readonly listed?: RemoteSession;
  };
}

export type InboxItem = LocalInboxItem | RemoteInboxItem;

export function isRemoteItem(item: InboxItem): item is RemoteInboxItem {
  return "remote" in item;
}

export interface Inbox<Item extends InboxItem = InboxItem> {
  readonly items: readonly Item[];
  readonly attention: number;
  readonly unread: number;
}

const ATTENTION_RANK: Readonly<Record<string, number>> = {
  permissionPending: 0,
  error: 1,
  needsInput: 2,
};

export function isUnread(session: AgentSession, seenAt: number | undefined): boolean {
  return seenAt === undefined || (session.since ?? 0) > seenAt;
}

export function buildInbox(input: InboxInput): Inbox<LocalInboxItem> {
  const items: LocalInboxItem[] = [];
  for (const workspace of input.workspaces) {
    const seen = input.seenByWorkspace[workspace.id] ?? {};
    for (const session of sessionsOf(input, workspace)) {
      if (session.phase === "attention") {
        items.push({ workspace, session });
      } else if (
        session.phase === "done" &&
        session.key !== input.viewing &&
        isUnread(session, seen[session.tabId])
      ) {
        items.push({ workspace, session });
      }
    }
  }
  return inboxOf(items);
}

export function inboxOf<Item extends InboxItem>(items: readonly Item[]): Inbox<Item> {
  const attention = items.filter(({ session }) => session.phase === "attention");
  const done = items.filter(({ session }) => session.phase === "done");
  attention.sort(
    (a, b) =>
      (ATTENTION_RANK[a.session.state] ?? 3) - (ATTENTION_RANK[b.session.state] ?? 3) ||
      longestWaitingFirst(a, b),
  );
  done.sort(longestWaitingFirst);
  return {
    items: [...attention, ...done],
    attention: attention.length,
    unread: done.length,
  };
}

export function unreadResults(inbox: Inbox) {
  return inbox.items.flatMap(({ session }) => {
    const { since } = session;
    return session.phase === "done" &&
      !session.limitWait &&
      since !== undefined &&
      Number.isFinite(since)
      ? [{ session, since }]
      : [];
  });
}

export function acknowledgedResults(inbox: Inbox, seen: RpcParams<"sessions.markSeen">["seen"]) {
  const unread = new Map(unreadResults(inbox).map((result) => [result.session.key, result]));
  return seen.flatMap(({ workspaceId, tabId, upTo }) => {
    const key = sessionKey(workspaceId, tabId);
    const result = unread.get(key);
    if (!result || result.since > upTo || result.session.workspaceId !== workspaceId) return [];
    unread.delete(key);
    return [result];
  });
}

export function sameItems(a: readonly InboxItem[], b: readonly InboxItem[]): boolean {
  return a.length === b.length && a.every((item, i) => sameItem(item, b[i] as InboxItem));
}

function sameItem(a: InboxItem, b: InboxItem): boolean {
  if (!sameFields(a.session, b.session)) return false;
  if (!isRemoteItem(a)) return !isRemoteItem(b) && a.workspace === b.workspace;
  return isRemoteItem(b) && JSON.stringify(a.remote) === JSON.stringify(b.remote);
}

function sameFields<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

function longestWaitingFirst(a: InboxItem, b: InboxItem): number {
  return (
    (a.session.since ?? 0) - (b.session.since ?? 0) || a.session.key.localeCompare(b.session.key)
  );
}

export function nextInboxItem(
  items: readonly InboxItem[],
  currentKey: string | null,
): InboxItem | undefined {
  if (items.length === 0) return undefined;
  const at = items.findIndex((item) => item.session.key === currentKey);
  return items[(at + 1) % items.length];
}
