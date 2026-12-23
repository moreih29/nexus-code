import { afterEach, expect, spyOn, test } from "bun:test";
import * as ipc from "../../../../../src/renderer/ipc/client";
import type { AgentTabController } from "../../../../../src/renderer/services/chat/agent-tab";
import { emptyCodexModel } from "../../../../../src/renderer/services/chat/codex/model";
import type { UserItem } from "../../../../../src/renderer/services/chat/model";
import { withRelayed } from "../../../../../src/renderer/services/chat/relayed";
import { chatKey, useChatStore } from "../../../../../src/renderer/services/chat/store";
import { runTypedCommand } from "../../../../../src/renderer/services/cli/chat-typed-command";
import { useAgentConversationsStore } from "../../../../../src/renderer/state/stores/agent-conversations";
import { useTabsStore } from "../../../../../src/renderer/state/stores/tabs";
import type { RelayedMessage, RelaySender } from "../../../../../src/shared/chat/relay";

const WS = "ws-typed-command";

afterEach(() => {
  useTabsStore.setState({ byWorkspace: {} });
  useChatStore.setState({ tabs: {} });
  useAgentConversationsStore.setState({ ids: [] });
});

function codexTab(told: () => void = () => {}) {
  const { id } = useTabsStore.getState().createTab(WS, { type: "codex", props: { cwd: "/p" } });
  const key = chatKey(WS, id);
  const patch = (model: object) =>
    useChatStore
      .getState()
      .update(key, (prev) => ({ ...prev, model: { ...prev.model, ...model } }));
  patch({ ...emptyCodexModel(), threadId: "th", process: "running" });
  const asked: [string, object][] = [];
  const controller = {
    get state() {
      return useChatStore.getState().tabs[key];
    },
    prepareSend: async () => {},
    flushNow: () => {},
    availableCollaborationModes: async () => false,
    currentThread: () => "th",
    ask: async (method: string, params: object) => {
      asked.push([method, params]);
      told();
      return {};
    },
  };
  const target = { agent: "codex", controller } as unknown as AgentTabController;
  return {
    target,
    asked,
    patch,
    id,
    run: (text: string, held?: boolean, from?: RelaySender) =>
      runTypedCommand(WS, id, target, text, held, from),
  };
}

test("a goal sent to a Codex tab is set, and comes back once its turn begins", async () => {
  const { run, asked, patch } = codexTab();
  let back = false;
  const ran = run("/goal All tests pass").then((result) => {
    back = true;
    return result;
  });
  await Bun.sleep(5);
  expect(asked).toEqual([
    [
      "thread/goal/set",
      { threadId: "th", objective: "All tests pass", status: "active", origin: "user" },
    ],
  ]);
  expect(back).toBe(false);
  patch({ running: true });
  expect(await ran).toEqual({ name: "goal" });
});

test("a command another agent sent is kept as that agent's, not the user's", async () => {
  const typed = (key: string, at: number): UserItem => ({
    kind: "user",
    key,
    text: "/goal clear",
    images: [],
    state: "taken",
    at,
  });
  const { run, patch, id } = codexTab(() =>
    patch({ items: [typed("typed-1", 5), typed("typed-2", 9)] }),
  );
  patch({ items: [typed("typed-1", 5)] });
  const from: RelaySender = { kind: "tab", agent: "claude", name: "Plan", tabId: "plan" };
  await run("/goal clear", false, from);
  expect(useAgentConversationsStore.getState().ids).toEqual([]);
  const props = useTabsStore.getState().byWorkspace[WS]?.[id]?.props as {
    relayed?: RelayedMessage[];
  };
  expect(props.relayed).toEqual([{ id: "typed-2", from, at: 9 }]);
  const shown = withRelayed([typed("typed-1", 5), typed("typed-2", 9)], props.relayed);
  expect(shown.map((item) => item.kind)).toEqual(["user", "received"]);
  expect(withRelayed([typed("typed-2", 30)], props.relayed)[0]?.kind).toBe("user");
});

test("a Codex conversation an agent starts with a command is remembered as that agent's", async () => {
  const goal: UserItem = {
    kind: "user",
    key: "typed-1",
    text: "/goal Pass",
    images: [],
    state: "taken",
    at: 1,
  };
  const { run, patch } = codexTab(() => patch({ items: [goal], running: true }));
  const saved = spyOn(ipc, "ipcCallResult").mockResolvedValue({ ok: true, value: undefined });
  try {
    await run("/goal Pass", false, { kind: "tab", agent: "claude", name: "Plan", tabId: "plan" });
  } finally {
    saved.mockRestore();
  }
  expect(useAgentConversationsStore.getState().ids).toEqual(["th"]);
});

test("text that is no command of the tab stays a message", async () => {
  const { run, asked } = codexTab();
  expect(await run("Run the tests")).toBeNull();
  expect(await run("/tmp/report.md is ready")).toBeNull();
  expect(asked).toEqual([]);
});

test("a setting is refused with the way to set it, and a held command while a turn runs", async () => {
  const { run, patch } = codexTab();
  await expect(run("/model gpt")).rejects.toThrow("chat set --model");
  patch({ running: true });
  await expect(run("/goal clear", true)).rejects.toThrow("runs at once");
});
