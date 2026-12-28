import { expect, test } from "bun:test";
import {
  toldWait,
  waitMessage,
  waitText,
} from "../../../../../src/renderer/services/agent-sessions/row-wait";
import { hookRowFacts } from "../../../../../src/renderer/services/agent-sessions/rows";
import type { PermissionAsk, SessionActivity } from "../../../../../src/shared/claude/activity";

test("a request told as one line is split into its tool and target again", () => {
  const wait = toldWait({ kind: "permission", text: "Bash touch a.txt" });
  expect(wait).toEqual({ kind: "permission", tool: "Bash", target: "touch a.txt" });
  expect(waitText(wait)).toBe("Bash touch a.txt");
});

test("a line that starts with no known tool stays whole", () => {
  const text = "Create a page Release notes";
  expect(toldWait({ kind: "permission", text })).toEqual({
    kind: "permission",
    tool: text,
    target: undefined,
  });
});

test("a question without text is still named", () => {
  expect(waitMessage(toldWait({ kind: "question", text: "" }))).not.toBe("");
});

test("a row names the request its buttons answer: the oldest, a subagent's too", () => {
  const asks = [
    { id: "a", tool: "Bash", target: "ls", agentId: "agent-1" },
    { id: "b", tool: "Bash", target: "pwd" },
  ] as unknown as PermissionAsk[];
  const activity = { tools: [], todos: [], agents: [], asks } as unknown as SessionActivity;
  expect(hookRowFacts(activity).wait).toMatchObject({ target: "ls" });
});
