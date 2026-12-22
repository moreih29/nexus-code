import { useTabsStore } from "../../state/stores/tabs";
import { existingChatController } from "./claude/controller";
import { chatKey, useChatStore } from "./store";

export function renameSessionTab(workspaceId: string, tabId: string, title: string): void {
  useTabsStore.getState().renameTab(workspaceId, tabId, title.trim());
  const controller = existingChatController(workspaceId, tabId);
  const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
  if (controller && chat?.model.process === "running") {
    void controller.renameSession(title).catch(() => {});
  }
}
