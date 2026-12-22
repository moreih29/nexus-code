import { describe, expect, it } from "bun:test";
import {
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
