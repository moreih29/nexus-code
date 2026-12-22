import { useTabsStore } from "../../state/stores/tabs";
import { existingChatController } from "./claude/controller";
import { existingCodexController } from "./codex/controller";
import { chatKey, useChatStore } from "./store";

export function renameSessionTab(workspaceId: string, tabId: string, title: string): void {
  useTabsStore.getState().renameTab(workspaceId, tabId, title.trim());
  const name = title.trim();
  const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
  if (!name || chat?.model.process !== "running") return;
  void existingChatController(workspaceId, tabId)
    ?.renameSession(name)
    .catch(() => {});
  const codex = existingCodexController(workspaceId, tabId);
  const threadId = codex?.currentThread();
  if (codex && threadId) void codex.ask("thread/name/set", { threadId, name }).catch(() => {});
}
