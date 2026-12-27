import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import {
  ContextMenuContent,
  ContextMenuItems,
  ContextMenuRoot,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { createPathActions } from "@/services/fs-mutations";
import { canSplitTab } from "@/services/split-tab";
import { toggleTabPin } from "@/state/operations";
import { showHeadlessBrowser } from "@/state/operations/tabs";
import { headlessBrowsersOf, useHeadlessBrowsersStore } from "@/state/stores/headless-browsers";
import { useTabEditingStore } from "@/state/stores/tab-editing";
import { type Tab, useTabsStore } from "@/state/stores/tabs";
import { useWorkspace } from "@/state/stores/workspaces";
import type { HeadlessBrowser } from "../../../../shared/cli/ui";
import type { ShellChoice } from "../../../../shared/pty/shell";
import { DND_TAB_ITEM_SELECTOR } from "../dnd/markers";
import { TabBar } from "../tabs/tab-bar";
import { buildGroupTabBarMenuItems, type TabContextInfo } from "./tab-bar-menu";
import { useGroupActions } from "./use-group-actions";

const NO_PAGES: readonly HeadlessBrowser[] = [];

interface GroupTabBarProps {
  workspaceId: string;
  leafId: string;
  tabIds: string[];
  tabs: Tab[];
  activeTabId: string | null;
  workspaceRootPath: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTerminalTab: (shell?: ShellChoice) => void;
  onNewUntitledTab: () => void;
  onNewBrowserTab: (partition?: string) => void;
  onShowAgentList: () => void;
  onNewClaudeTab: (profileId?: string) => void;
  onNewCodexTab: (profileId?: string) => void;
}

export function GroupTabBar({
  workspaceId,
  leafId,
  tabIds,
  tabs,
  activeTabId,
  workspaceRootPath,
  onSelectTab,
  onCloseTab,
  onNewTerminalTab,
  onNewUntitledTab,
  onNewBrowserTab,
  onShowAgentList,
  onNewClaudeTab,
  onNewCodexTab,
}: GroupTabBarProps) {
  const [contextTabId, setContextTabId] = useState<string | null>(null);
  const handleTabContextMenu = useCallback((tabId: string) => setContextTabId(tabId), []);

  const { t } = useTranslation();
  const headlessBrowsers = useHeadlessBrowsersStore(
    useShallow((state) =>
      contextTabId ? headlessBrowsersOf(state.pages, workspaceId, contextTabId) : NO_PAGES,
    ),
  );

  const focusMovesElsewhere = useRef(false);

  const contextTab = contextTabId
    ? useTabsStore.getState().byWorkspace[workspaceId]?.[contextTabId]
    : null;
  const contextInfo: TabContextInfo | null = contextTab
    ? {
        isPinned: !!contextTab.isPinned,
        isEditor: contextTab.type === "editor",
        canRename:
          contextTab.type === "terminal" ||
          contextTab.type === "claude" ||
          contextTab.type === "codex",
        canSplit: canSplitTab(contextTab.type, tabIds.length),
      }
    : null;

  const actions = useGroupActions({
    workspaceId,
    leafId,
    getContextTabId: () => contextTabId ?? "",
    getTabIds: () => tabIds,
    onSplit: () => {
      focusMovesElsewhere.current = true;
    },
  });

  const pathActions = createPathActions({
    workspaceId,
    workspaceRootPath,
    getAbsPath: () =>
      contextTab && contextTab.type === "editor" ? contextTab.props.filePath : null,
  });

  function togglePin() {
    if (!contextTabId) return;
    toggleTabPin(workspaceId, contextTabId);
  }

  function renameTab() {
    if (!contextTabId) return;
    focusMovesElsewhere.current = true;
    useTabEditingStore.getState().startEditing(contextTabId);
  }

  const isRemote = useWorkspace(workspaceId, (w) => w?.location.kind !== "local");

  const menuItems = buildGroupTabBarMenuItems({
    context: contextInfo,
    actions,
    togglePin,
    copyPath: pathActions.copyPath,
    copyRelativePath: pathActions.copyRelativePath,
    revealInFinder: isRemote ? undefined : pathActions.revealInFinder,
    renameTab,
  });
  if (headlessBrowsers.length > 0) {
    menuItems.push({ kind: "separator" });
    for (const page of headlessBrowsers) {
      menuItems.push({
        kind: "item",
        label: t("tabBar.show_headless_browser", { title: page.title || page.url }),
        onSelect: () => showHeadlessBrowser(page.workspaceId, page.id, page.url),
      });
    }
  }

  return (
    <ContextMenuRoot onOpenChange={(open) => !open && setContextTabId(null)}>
      <ContextMenuTrigger>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: only keeps the menu to the tabs */}
        <div
          onContextMenu={(e) => {
            if (!(e.target as Element).closest(DND_TAB_ITEM_SELECTOR)) e.preventDefault();
          }}
        >
          <TabBar
            workspaceId={workspaceId}
            leafId={leafId}
            tabs={tabs}
            activeTabId={activeTabId}
            onSelectTab={onSelectTab}
            onCloseTab={onCloseTab}
            onNewTerminalTab={onNewTerminalTab}
            onNewUntitledTab={onNewUntitledTab}
            onNewBrowserTab={onNewBrowserTab}
            onShowAgentList={onShowAgentList}
            onNewClaudeTab={onNewClaudeTab}
            onNewCodexTab={onNewCodexTab}
            onTabContextMenu={handleTabContextMenu}
          />
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent
        onCloseAutoFocus={(e) => {
          if (focusMovesElsewhere.current) {
            e.preventDefault();
            focusMovesElsewhere.current = false;
          }
        }}
      >
        <ContextMenuItems items={menuItems} />
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}
