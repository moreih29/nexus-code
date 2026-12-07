import { afterEach, expect, spyOn, test } from "bun:test";
import * as agentTab from "../../../../../src/renderer/services/chat/agent-tab";
import { ChatController } from "../../../../../src/renderer/services/chat/claude/controller";
import {
  type ChatPhase,
  emptyTabState,
  useChatStore,
} from "../../../../../src/renderer/services/chat/store";
import { chatHandlers } from "../../../../../src/renderer/services/cli/chat-actions";
import { useTabsStore } from "../../../../../src/renderer/state/stores/tabs";

const workspaceId = "ws-chat-restart";
const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

function tabIn(phase: ChatPhase) {
  const tabId = useTabsStore
    .getState()
    .createTab(workspaceId, { type: "claude", props: { cwd: "/workspace" } }).id;
  const controller = new ChatController({ workspaceId, tabId, cwd: "/workspace" });
  useChatStore.getState().update(controller.key, () => ({ ...emptyTabState(), phase }));
  const target = spyOn(agentTab, "agentTabController").mockReturnValue({
    agent: "claude",
    controller,
  });
  const open = spyOn(controller, "open").mockResolvedValue(undefined);
  const restart = spyOn(controller, "restart").mockResolvedValue(undefined);
  restores.push(() => {
    target.mockRestore();
    useChatStore.getState().remove(controller.key);
    useTabsStore.getState().removeTab(workspaceId, tabId);
  });
  return { tabId, open, restart };
}

test("a restart opens a tab whose program was never started", async () => {
  const { tabId, open, restart } = tabIn("idle");
  await chatHandlers["chat.restart"]({ workspaceId, tabId });
  expect(open).toHaveBeenCalledTimes(1);
  expect(restart).not.toHaveBeenCalled();
});

test("a restart says the connection dropped when the tab is held", async () => {
  const { tabId, open, restart } = tabIn("held");
  await expect(chatHandlers["chat.restart"]({ workspaceId, tabId })).rejects.toThrow(
    "its workspace's connection dropped",
  );
  expect(open).not.toHaveBeenCalled();
  expect(restart).not.toHaveBeenCalled();
});

test("a restart still refuses while the program is starting", async () => {
  const { tabId } = tabIn("starting");
  await expect(chatHandlers["chat.restart"]({ workspaceId, tabId })).rejects.toThrow(
    "its program is starting",
  );
});
