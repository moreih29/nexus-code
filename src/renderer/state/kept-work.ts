import i18next from "i18next";
import { showToast } from "../components/ui/toast";
import { tabExists } from "../services/agent-view/show";
import { keepChats } from "../services/chat/kept-chats";
import {
  dropDiscardedBuffers,
  forgetBuffer,
  keptBuffers,
  rememberDiscardedBuffers,
} from "../services/editor/model/kept-buffers";
import { keepPeerDrafts } from "../services/remote/peer-drafts";
import { openEditorTab, openUntitledTab } from "./operations/tabs";
import { useLayoutStore } from "./stores/layout";
import { useTabsStore } from "./stores/tabs";
import { registerWorkspaceCleanup } from "./workspace-cleanup";

function restoreBuffers(): void {
  let restored = 0;
  for (const buffer of keptBuffers()) {
    const { workspaceId } = buffer;
    if (!useLayoutStore.getState().byWorkspace[workspaceId]) continue;
    restored++;
    if ("untitledIndex" in buffer) {
      openUntitledTab(workspaceId, buffer.untitledIndex);
      continue;
    }
    const filePath = buffer.absolutePath;
    const tabs = Object.values(useTabsStore.getState().byWorkspace[workspaceId] ?? {});
    if (!tabs.some((tab) => tab.type === "editor" && tab.props.filePath === filePath))
      openEditorTab(workspaceId, { workspaceId, filePath });
  }
  if (restored > 0)
    showToast({ kind: "info", message: i18next.t("files:unsavedRestored", { count: restored }) });
}

export function startKeepingWork(): void {
  dropDiscardedBuffers();
  keepChats(tabExists);
  keepPeerDrafts();
  restoreBuffers();
  window.addEventListener("pagehide", rememberDiscardedBuffers);
  registerWorkspaceCleanup((workspaceId) => {
    for (const buffer of keptBuffers())
      if (buffer.workspaceId === workspaceId) forgetBuffer(buffer.cacheUri);
  });
}
