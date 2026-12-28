import { expect, test } from "bun:test";
import type { RemoteConsent, RemoteSession } from "../../../../../packages/remote-protocol/src/rpc";
import {
  type InboxItem,
  inboxOf,
  type LocalInboxItem,
  sameItems,
} from "../../../../../src/renderer/services/agent-sessions/inbox";
import type { AgentSession } from "../../../../../src/renderer/services/agent-sessions/model";
import { remoteInboxItems } from "../../../../../src/renderer/services/agent-view/remote-inbox";
import type { RoomPeer } from "../../../../../src/shared/remote/room";

const peer = { id: "d1", name: "Work PC", platform: "win32", online: true } as RoomPeer;

const session = (over: Partial<RemoteSession>): RemoteSession => ({
  workspaceId: "w1",
  tabId: "t1",
  kind: "claude",
  title: "Claude",
  state: "idle",
  ...over,
});

const consent = {
  id: "c1",
  at: 5,
  from: { workspaceId: "w1", tabId: "t1" },
  workspaceId: "w1",
  change: { kind: "chatMode" },
} as RemoteConsent;

const itemsOf = (sessions: RemoteSession[], consents: RemoteConsent[] = []) =>
  remoteInboxItems(
    "account",
    [
      {
        peer,
        workspaces: [
          { id: "w0", name: "app", path: "/app" },
          { id: "w1", name: "fix-login", path: "/app-fix", parentId: "w0" },
        ],
        sessions,
        consents,
      },
    ],
    () => "Change the mode",
  );

test("only sessions of another computer that wait or have a new result are listed", () => {
  const items = itemsOf([
    session({ tabId: "ask", state: "needs-you", waiting: { kind: "permission", text: "Bash ls" } }),
    session({ tabId: "busy", state: "running" }),
    session({ tabId: "done", state: "new-result" }),
    session({ tabId: "failed", failed: true }),
    session({ tabId: "idle" }),
  ]);
  expect(items.map(({ remote }) => remote.listed?.tabId)).toEqual(["ask", "done", "failed"]);
  expect(items[0]?.remote.parent?.name).toBe("app");
  expect(inboxOf(items)).toMatchObject({ attention: 2, unread: 1 });
});

test("a request to approve an agent's action counts too", () => {
  const [item] = itemsOf([session({ kind: "codex" })], [consent]);
  expect(item?.remote.listed).toBeUndefined();
  expect(item?.session).toMatchObject({
    phase: "attention",
    message: "Change the mode",
    agent: "codex",
  });
});

test("both computers' requests are in one order, the longest waiting first", () => {
  const local = {
    workspace: {},
    session: {
      key: "local",
      state: "permissionPending",
      phase: "attention",
      since: 20,
    } as AgentSession,
  } as LocalInboxItem;
  const ask = (tabId: string, since: number) =>
    session({ tabId, state: "needs-you", since, waiting: { kind: "permission", text: "Bash ls" } });
  const items: InboxItem[] = [local, ...itemsOf([ask("late", 30), ask("early", 10)])];
  expect(inboxOf(items).items.map((item) => item.session.since)).toEqual([10, 20, 30]);
});

test("a list read again without a change is told from one that changed", () => {
  const read = (tabId = "ask", waiting = "Bash ls") =>
    itemsOf(
      [
        session({
          tabId,
          state: "needs-you",
          since: 1,
          waiting: { kind: "permission", text: waiting },
        }),
        session({ tabId: "done", state: "new-result" }),
      ],
      [consent],
    );
  expect(sameItems(read(), read())).toBe(true);
  expect(sameItems(read(), read("other"))).toBe(false);
  expect(sameItems(read(), read("ask", "Bash rm"))).toBe(false);
  expect(sameItems(read(), read().slice(1))).toBe(false);
});
