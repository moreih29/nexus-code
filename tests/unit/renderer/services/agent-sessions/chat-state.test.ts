import { describe, expect, it } from "bun:test";
import {
  chatSinceOf,
  chatStateOf,
  claudeChatStateOf,
} from "../../../../../src/renderer/services/agent-sessions/chat-state";
import type { ChatModel, ResultInfo } from "../../../../../src/renderer/services/chat/model";
import { type ChatTabState, emptyTabState } from "../../../../../src/renderer/services/chat/store";

const STARTED = 10_000;

function chat(
  model: Partial<ChatModel> = {},
  phase: ChatTabState["phase"] = "ready",
): ChatTabState {
  const empty = emptyTabState();
  return { ...empty, phase, model: { ...empty.model, ...model } };
}

const ended = (at: number, outcome: ResultInfo["outcome"] = "completed") => ({
  lastResult: { subtype: outcome, outcome, at, error: "no credit" },
});

const said = (at?: number) =>
  ({ kind: "user", key: `u${at}`, text: "hi", state: "taken", at }) as ChatModel["items"][number];

describe("chatSinceOf", () => {
  it("counts from the turn's start, its end, then the last dated item", () => {
    const items = [said(1_000), said(2_000), said()];
    const turn = { startedAt: 30_000 } as ChatModel["turn"];
    expect(chatSinceOf(chat({ items, ...ended(20_000), running: true, turn }))).toBe(30_000);
    expect(chatSinceOf(chat({ items, ...ended(20_000) }))).toBe(20_000);
    expect(chatSinceOf(chat({ items }))).toBe(2_000);
  });

  it("says nothing for a conversation that has not begun", () => {
    expect(chatSinceOf(chat())).toBeUndefined();
  });

  it("dates a conversation restored after a restart by its last message", () => {
    expect(chatStateOf(chat({ items: [said(1_000)] }), undefined, false, STARTED)).toMatchObject({
      state: "idle",
      since: 1_000,
    });
  });
});

describe("chatStateOf", () => {
  it("has a new result until the user looks at the tab after its turn ended", () => {
    const done = chat(ended(20_000));
    expect(chatStateOf(done, undefined, false, STARTED)).toMatchObject({
      state: "completed",
      since: 20_000,
    });
    expect(chatStateOf(done, 15_000, false, STARTED).state).toBe("completed");
    expect(chatStateOf(done, 20_000, false, STARTED).state).toBe("idle");
    expect(chatStateOf(done, undefined, true, STARTED).state).toBe("idle");
  });

  it("tells a failed turn as an error, and why, until the next turn", () => {
    const failed = chat(ended(20_000, "error"));
    expect(chatStateOf(failed, undefined, false, STARTED)).toMatchObject({
      state: "error",
      message: "no credit",
    });
    expect(chatStateOf(failed, 30_000, true, STARTED).state).toBe("error");
    expect(claudeChatStateOf(failed, 30_000, true)).toEqual(
      chatStateOf(failed, 30_000, true, STARTED),
    );
  });

  it("does not count a turn the user stopped, or one before the app started", () => {
    expect(chatStateOf(chat(ended(20_000, "interrupted")), undefined, false, STARTED).state).toBe(
      "idle",
    );
    expect(chatStateOf(chat(ended(5_000)), undefined, false, STARTED).state).toBe("idle");
    expect(
      chatStateOf(
        chat({ lastResult: { subtype: "completed", outcome: "completed" } }),
        undefined,
        false,
        STARTED,
      ).state,
    ).toBe("idle");
  });
});
