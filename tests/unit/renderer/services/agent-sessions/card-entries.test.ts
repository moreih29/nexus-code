import { describe, expect, test } from "bun:test";
import {
  cardEntries,
  chatCardEntries,
} from "../../../../../src/renderer/services/agent-sessions/use-card-entries";
import type { ChatModel } from "../../../../../src/renderer/services/chat/model";
import { type ChatTabState, emptyTabState } from "../../../../../src/renderer/services/chat/store";
import type { Tab } from "../../../../../src/renderer/state/stores/tabs";
import type { PermissionAsk, SessionActivity } from "../../../../../src/shared/claude/activity";
import type { StatusEntry } from "../../../../../src/shared/claude/status";

const told: StatusEntry = {
  workspaceId: "w1",
  tabId: "t1",
  status: "permissionPending",
  message: "Claude needs your permission to use Bash",
  since: 10,
};

const ask = (id: string, target: string, agentId?: string): PermissionAsk => ({
  id,
  tool: "Bash",
  target,
  always: [],
  since: 1,
  ...(agentId ? { agentId } : {}),
});

const activity = (...asks: PermissionAsk[]) =>
  new Map([["w1:t1", { tools: [], todos: [], agents: [], asks } as unknown as SessionActivity]]);

const chat = (model: Partial<ChatModel>): ChatTabState => {
  const empty = emptyTabState();
  return { ...empty, phase: "ready", model: { ...empty.model, ...model } };
};

const permissions = [
  { requestId: "r1", toolName: "Bash", input: { command: "bun test" } },
] as unknown as ChatModel["permissions"];

const chatsOf = (type: "claude" | "codex", state: ChatTabState) =>
  chatCardEntries(
    {
      tabsByWorkspace: { w1: { t1: { id: "t1", type } as unknown as Tab } },
      chats: { "w1:t1": state },
    },
    ["w1"],
  );

describe("the text on a workspace's card", () => {
  test("says what a terminal asks to run, as another computer's card does", () => {
    const [entry] = cardEntries([told], new Map(), activity(ask("a", "touch a.txt")), new Set());
    expect(entry).toMatchObject({ status: "permissionPending", message: "Bash touch a.txt" });
  });

  test("moves on to the next request once the first is answered", () => {
    const asks = activity(ask("a", "ls", "agent-1"), ask("b", "pwd"));
    expect(cardEntries([told], new Map(), asks, new Set())[0].message).toBe("Bash ls");
    expect(cardEntries([told], new Map(), asks, new Set(["w1|t1|a"]))[0].message).toBe("Bash pwd");
  });

  test("keeps the hook's message where no request is known", () => {
    expect(cardEntries([told], new Map(), new Map(), new Set())).toEqual([told]);
  });

  test("says what a Claude conversation asks, once", () => {
    const entries = cardEntries(
      [told],
      chatsOf("claude", chat({ permissions })),
      new Map(),
      new Set(),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].message).toBe("Bash bun test");
  });

  test("includes Codex conversations", () => {
    expect([...chatsOf("codex", chat({ permissions })).values()]).toMatchObject([
      { status: "permissionPending", message: "Bash bun test" },
    ]);
  });
});
