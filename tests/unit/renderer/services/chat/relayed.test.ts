import { describe, expect, it } from "bun:test";
import type { ChatItem, UserItem } from "../../../../../src/renderer/services/chat/model";
import { followsMessage } from "../../../../../src/renderer/services/chat/profile-moves";
import {
  relayedOf,
  relaySenderText,
  withRelayed,
} from "../../../../../src/renderer/services/chat/relayed";
import {
  RELAYED_KEPT,
  type RelayedMessage,
  type RelaySender,
  relayedText,
  relayHeader,
  relaySenderOf,
  withoutRelayHeader,
  withRelayedMessage,
} from "../../../../../src/shared/chat/relay";

const TAB: RelaySender = {
  kind: "tab",
  agent: "claude",
  name: "Plan the refactor",
  workspaceId: "ws-1",
  tabId: "tab-1",
};

const user = (key: string, text: string, extra: Partial<UserItem> = {}): UserItem => ({
  kind: "user",
  key,
  text,
  images: [],
  state: "taken",
  ...extra,
});

const record = (id: string, extra: Partial<RelayedMessage> = {}): RelayedMessage => ({
  id,
  from: TAB,
  at: 1,
  ...extra,
});

describe("the line the agent reads", () => {
  it("names who sent it, says the user did not, and that the answer goes back", () => {
    expect(relayHeader({ ...TAB, waits: true })).toBe(
      '[nexus] The "Plan the refactor" tab (Claude) sent this, not the user. Your answer here is what it reads.',
    );
    expect(relayHeader({ kind: "terminal", agent: "codex", name: "zsh" })).toStartWith(
      '[nexus] Codex in the "zsh" terminal sent this, not the user.',
    );
    expect(relayHeader({ kind: "manager" })).toStartWith(
      "[nexus] The manager (an agent the user runs) sent this, not the user.",
    );
  });

  it("from the app, says so, and gives no command to answer it", () => {
    expect(relayHeader({ kind: "app" })).toBe(
      "[nexus] NexusCode, the app, sent this on its own, not the user.",
    );
  });

  it("to a sender that does not wait, says how to write the answer back", () => {
    expect(relayHeader({ ...TAB, waits: false })).toBe(
      '[nexus] The "Plan the refactor" tab (Claude) sent this, not the user. ' +
        "It is not waiting for an answer here; to answer it: nexus chat send tab-1 --workspace ws-1 -",
    );
    expect(relayHeader(TAB)).toBe(
      '[nexus] The "Plan the refactor" tab (Claude) sent this, not the user. ' +
        "Your answer here is what it reads if it waits; to write to it later: " +
        "nexus chat send tab-1 --workspace ws-1 -",
    );
    expect(
      relayHeader({
        kind: "terminal",
        agent: "claude",
        name: "zsh",
        workspaceId: "w",
        tabId: "t",
        waits: false,
      }),
    ).toEndWith("to answer it: nexus terminal send t --workspace w -");
    expect(relayHeader({ kind: "manager", waits: false })).toEndWith(
      "Your answer here is what it reads.",
    );
  });

  it("from another computer, names it, and how to write to the sender later", () => {
    const device = { id: "3f2a91c0-aaaa", name: "MacBook" };
    expect(
      relayHeader({
        ...TAB,
        workspaceId: "5e6f7a8b-bbbb",
        tabId: "1a2b3c4d-cccc",
        device,
        waits: true,
      }),
    ).toBe(
      '[nexus] The "Plan the refactor" tab (Claude) on the computer "MacBook" sent this, not the user. ' +
        "Your answer here is what it reads; to write to it later: " +
        "nexus chat send 1a2b3c4d --workspace 5e6f7a8b --device 3f2a91c0 -",
    );
    expect(
      relayHeader({
        kind: "terminal",
        agent: "claude",
        name: "zsh",
        workspaceId: "w",
        tabId: "t",
        device,
      }),
    ).toEndWith("nexus terminal send t --workspace w --device 3f2a91c0 -");
    expect(
      relayHeader({
        ...TAB,
        workspaceId: "5e6f7a8b-bbbb",
        tabId: "1a2b3c4d-cccc",
        device,
        waits: false,
      }),
    ).toBe(
      '[nexus] The "Plan the refactor" tab (Claude) on the computer "MacBook" sent this, not the user. ' +
        "It is not waiting for an answer here; to answer it: " +
        "nexus chat send 1a2b3c4d --workspace 5e6f7a8b --device 3f2a91c0 -",
    );
    const text = relayedText({ ...TAB, device }, "Hi.");
    expect(withoutRelayHeader(text)).toBe("Hi.");
  });

  it("names its sender again from the line alone", () => {
    const senders: RelaySender[] = [
      { kind: "tab", agent: "codex", name: 'say "hi" \\ on the computer "x"' },
      { kind: "tab", agent: "claude" },
      { kind: "terminal", agent: "claude", name: "zsh" },
      { kind: "terminal" },
      { kind: "manager" },
      { kind: "app" },
      { kind: "tab", agent: "claude", name: "Plan", device: { id: "d1", name: "Office" } },
      { kind: "manager", device: { id: "", name: "Office" } },
    ];
    for (const from of senders) {
      for (const waits of [true, false, undefined]) {
        const text = relayedText(
          { ...from, workspaceId: "ws-1234567890", tabId: "tab-1234567890", waits },
          "Hi.",
        );
        const { device, ...rest } = from;
        const parsed = relaySenderOf(text);
        expect(parsed && { ...parsed, device: undefined }).toEqual({ ...rest, device: undefined });
        expect(parsed?.device?.name).toBe(device?.name);
      }
    }
    expect(relaySenderOf("[nexus] hello\n\nHi.")).toBeUndefined();
    expect(relaySenderOf("Hi.")).toBeUndefined();
  });

  it("goes before the message, and comes off it again", () => {
    const text = relayedText(TAB, "Run the tests.\n\nThen tell me.");
    expect(text).toStartWith(`${relayHeader(TAB)}\n\nRun the tests.`);
    expect(withoutRelayHeader(text)).toBe("Run the tests.\n\nThen tell me.");
    expect(withoutRelayHeader("Run the tests.")).toBe("Run the tests.");
  });

  it("is kept for the latest messages, one record an id", () => {
    const told = withRelayedMessage([record("a"), record("b")], record("a", { turnId: "t1" }));
    expect(told.map((r) => [r.id, r.turnId])).toEqual([
      ["b", undefined],
      ["a", "t1"],
    ]);
    const many = Array.from({ length: RELAYED_KEPT + 3 }, (_, i) => record(`m${i}`));
    const kept = many.reduce<RelayedMessage[]>((all, r) => withRelayedMessage(all, r), []);
    expect(kept).toHaveLength(RELAYED_KEPT);
    expect(kept[0]?.id).toBe("m3");
  });
});

describe("withRelayed", () => {
  const said = relayedText(TAB, "Run the tests.");

  it("keeps the images of a message it shows as received", () => {
    const image = { mediaType: "image/png", data: "AAAA" };
    const [shown] = withRelayed(
      [user("u1", said, { uuid: "u1", images: [image] })],
      [record("u1")],
    );
    expect(shown).toMatchObject({ kind: "received", text: "Run the tests.", images: [image] });
  });

  it("shows a message a record names as received from its sender, without the line", () => {
    const items: ChatItem[] = [user("u1", said, { uuid: "uuid-1", at: 5 }), user("u2", "mine")];
    const shown = withRelayed(items, [record("uuid-1")]);
    expect(shown[0]).toEqual({
      kind: "received",
      key: "u1",
      uuid: "uuid-1",
      from: TAB,
      text: "Run the tests.",
      at: 5,
    });
    expect(shown[1]).toBe(items[1] as ChatItem);
    expect(followsMessage(shown[0] as ChatItem, "uuid-1")).toBe(true);
  });

  it("finds a Codex message by its client id, then by its turn once the thread renumbered it", () => {
    const live: ChatItem[] = [user("u-app-1", said, { state: "sent" })];
    expect(withRelayed(live, [record("app-1")])[0]?.kind).toBe("received");
    const resumed: ChatItem[] = [
      user("u1.0.0", "the user's first", { uuid: "item-1", turnId: "turn-1" }),
      user("u1.0.1", said, { uuid: "item-2", turnId: "turn-1" }),
      user("u1.1.0", said, { uuid: "item-3", turnId: "turn-2" }),
    ];
    const shown = withRelayed(resumed, [
      record("app-1", { turnId: "turn-1" }),
      record("app-2", { turnId: "turn-2", from: { kind: "manager" } }),
    ]);
    expect(shown.map((i) => i.kind)).toEqual(["user", "received", "received"]);
    expect(shown[2]?.kind === "received" && shown[2].from).toEqual({ kind: "manager" });
  });

  it("shows a resumed message as received from the sender its line names when no record does", () => {
    const items: ChatItem[] = [user("u1", said, { uuid: "uuid-9", at: 3 }), user("u2", "mine")];
    for (const records of [[record("uuid-1")], undefined]) {
      const shown = withRelayed(items, records);
      expect(shown[0]).toEqual({
        kind: "received",
        key: "u1",
        uuid: "uuid-9",
        from: { kind: "tab", agent: "claude", name: "Plan the refactor" },
        text: "Run the tests.",
        at: 3,
      });
      expect(shown[1]).toBe(items[1] as ChatItem);
    }
    expect(withRelayed(items, undefined)[0]).toBe(withRelayed(items, undefined)[0] as ChatItem);
  });

  it("leaves every item when no record or line names a sender", () => {
    const items: ChatItem[] = [
      user("u1", "mine"),
      user("u2", "[nexus] something the user typed\n\nhello"),
    ];
    expect(withRelayed(items, [record("uuid-1")])).toBe(items);
    expect(withRelayed(items, undefined)).toBe(items);
  });

  it("shows the same item for the same message each time, so the list does not render it again", () => {
    const items: ChatItem[] = [user("u1", said, { uuid: "uuid-1" })];
    const records = [record("uuid-1")];
    const first = withRelayed(items, records)[0];
    expect(withRelayed([...items, user("u2", "mine")], [...records])[0]).toBe(first as ChatItem);
    const other = withRelayed(items, [record("uuid-1", { from: { kind: "manager" } })])[0];
    expect(other).not.toBe(first as ChatItem);
    expect(other?.kind === "received" && other.from).toEqual({ kind: "manager" });
  });

  it("keeps one still waiting for the agent where it waits, without the line", () => {
    const waiting = user("u1", said, { state: "sent", queued: true, sentUuid: "uuid-1" });
    const [shown] = withRelayed([waiting], [record("uuid-1")]);
    expect(shown).toEqual({ ...waiting, text: "Run the tests." });
  });

  it("names the sender in words for chat read and /export", () => {
    expect(relaySenderText(TAB)).toBe('tab "Plan the refactor"');
    expect(relaySenderText({ kind: "terminal", agent: "codex", name: "zsh" })).toBe(
      'Codex in terminal "zsh"',
    );
    expect(relaySenderText({ kind: "manager" })).toBe("the manager");
    expect(relaySenderText({ kind: "peer", name: "other" })).toBeUndefined();
    expect(relaySenderText({ kind: "app" })).toBe("NexusCode (the app)");
  });

  it("shows app, terminal opener, and user messages in the same resumed turn", () => {
    const app = { kind: "app" } as const;
    const openedBy = { ...TAB, kind: "terminal", agent: "codex" } as const;
    const turnId = "turn-1";
    const props = {
      relayed: [record("agent-id", { from: openedBy, at: 2, turnId })],
      fromApp: [{ id: "app-id", at: 1, turnId }],
    };
    const records = relayedOf(props);
    expect(relayedOf(props)).toBe(records);
    expect(relayedOf({ relayed: props.relayed })).toBe(props.relayed);
    const typed = user("u1.0.1", "Go on.", { turnId });
    const [appItem, userItem, agentItem] = withRelayed(
      [
        user("u1.0.0", relayedText(app, "Go on."), { turnId }),
        typed,
        user("u1.0.2", relayedText(openedBy, "Run the tests."), { turnId }),
      ],
      records,
    );
    expect(appItem).toMatchObject({ kind: "received", from: app, text: "Go on." });
    expect(userItem).toBe(typed);
    expect(agentItem).toMatchObject({ kind: "received", from: openedBy, text: "Run the tests." });
  });
});
