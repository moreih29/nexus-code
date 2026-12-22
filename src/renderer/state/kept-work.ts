import i18next from "i18next";
import type { RelaySender } from "../../shared/chat/relay";
import { showToast } from "../components/ui/toast";
import { parseSessionKey } from "../services/agent-view/layout";
import { tabExists } from "../services/agent-view/show";
import { keepChats } from "../services/chat/kept-chats";
import { relayedOf } from "../services/chat/relayed";
import {
  dropDiscardedBuffers,
  forgetBuffer,
  keptBuffers,
  rememberDiscardedBuffers,
} from "../services/editor/model/kept-buffers";
import { keptWork } from "../services/kept-work";
import { keepPeerDrafts } from "../services/remote/peer-drafts";
import { openEditorTab, openUntitledTab } from "./operations/tabs";
import { useLayoutStore } from "./stores/layout";
import { useTabsStore } from "./stores/tabs";
import { registerWorkspaceCleanup } from "./workspace-cleanup";

function senderIn(key: string, id: string): RelaySender | undefined {
  const ref = parseSessionKey(key);
  const tab = ref && useTabsStore.getState().byWorkspace[ref.workspaceId]?.[ref.tabId];
  if (tab?.type !== "claude" && tab?.type !== "codex") return undefined;
  return relayedOf(tab.props)?.find((record) => record.id === id)?.from;
}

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
  keepChats(tabExists, keptWork, senderIn);
  keepPeerDrafts();
  restoreBuffers();
  window.addEventListener("pagehide", rememberDiscardedBuffers);
  registerWorkspaceCleanup((workspaceId) => {
    for (const buffer of keptBuffers())
      if (buffer.workspaceId === workspaceId) forgetBuffer(buffer.cacheUri);
  });
}
