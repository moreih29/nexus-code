import { expect, test } from "bun:test";
import { sessionTabs } from "../../../../../src/renderer/services/chat/sessions";
import type { Tab } from "../../../../../src/renderer/state/stores/tabs";

function claude(id: string, props: object): Tab {
  return { id, type: "claude", title: id, props: { cwd: "/p", ...props } } as unknown as Tab;
}

test("a conversation moved to another profile stays open in its tab before its first message there", () => {
  const tabs = {
    a: claude("a", { fork: { sessionId: "moved", profileId: "p1" } }),
    b: claude("b", { sessionId: "own" }),
  };
  expect([...sessionTabs(tabs, "none")]).toEqual([
    ["moved", "a"],
    ["own", "b"],
  ]);
});

test("a fork in the same profile or from an earlier message is not the original", () => {
  const tabs = {
    a: claude("a", { fork: { sessionId: "same" } }),
    b: claude("b", { fork: { sessionId: "part", profileId: "p1", at: "m1" } }),
  };
  expect(sessionTabs(tabs, "none").size).toBe(0);
});
