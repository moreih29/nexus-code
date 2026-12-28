import { Bot, EyeOff, FilePlus, Globe } from "lucide-react";
import { Tabs as RadixTabs } from "radix-ui";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DND_TAB_BAR_ATTR } from "@/components/workspace/dnd/markers";
import { shortcutFor } from "@/keybindings/shortcut-labels";
import { requestTabFocus } from "@/services/tab-focus";
import { basename } from "@/utils/path";
import { PRIVATE_BROWSER_PARTITION } from "../../../../shared/browser/partition";
import { profilePartition } from "../../../../shared/browser/profiles";
import { COMMANDS } from "../../../../shared/keybindings/commands";
import type { ShellChoice } from "../../../../shared/pty/shell";
import { useBrowserProfilesStore } from "../../../state/stores/browser-profiles";
import type { EditorTab, Tab } from "../../../state/stores/tabs";
import { NewChatMenuItems } from "../../agent-profiles/new-chat-menu";
import { NewTerminalMenuItems } from "../../agent-profiles/new-terminal-menu";
import { formatDiffRefPair } from "../../editor/format-diff-refs";
import { useTabBarDropTarget } from "../dnd/use-tab-bar-drop-target";
import { TabIcon } from "./tab-icons";
import { TabItem } from "./tab-item";
import { NewTabButton, TAB_STRIP_CLASS, TabStrip } from "./tab-strip";

interface TabBarProps {
  workspaceId: string;
  leafId: string;
  tabs: Tab[];
  activeTabId: string | null;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewTerminalTab: (shell?: ShellChoice) => void;
  onNewUntitledTab: () => void;
  onNewBrowserTab: (partition?: string) => void;
  onShowAgentList: () => void;
  onNewClaudeTab: (profileId?: string) => void;
  onNewCodexTab: (profileId?: string) => void;
  onTabContextMenu?: (tabId: string, event: React.MouseEvent) => void;
}

export function TabBar({
  workspaceId,
  leafId,
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onNewTerminalTab,
  onNewUntitledTab,
  onNewBrowserTab,
  onShowAgentList,
  onNewClaudeTab,
  onNewCodexTab,
  onTabContextMenu,
}: TabBarProps) {
  const { t } = useTranslation();
  const browserProfiles = useBrowserProfilesStore((state) => state.profiles);
  const { barRef, tabsListRef, insertion } = useTabBarDropTarget({ workspaceId, leafId });

  const sortedTabs = useMemo(() => {
    const pinned = tabs.filter((t) => t.isPinned);
    const unpinned = tabs.filter((t) => !t.isPinned);
    return [...pinned, ...unpinned];
  }, [tabs]);
  const sortedIds = useMemo(() => sortedTabs.map((tab) => tab.id), [sortedTabs]);

  const externalTabParentDir = useMemo(() => {
    const suffixMap = new Map<string, string | undefined>();
    const externalTabs = tabs.filter(
      (t): t is EditorTab => t.type === "editor" && t.props.origin === "external",
    );
    const basenameCount = new Map<string, number>();
    for (const t of externalTabs) {
      const name = basename(t.props.filePath);
      basenameCount.set(name, (basenameCount.get(name) ?? 0) + 1);
    }
    for (const t of externalTabs) {
      const name = basename(t.props.filePath);
      if ((basenameCount.get(name) ?? 0) > 1) {
        const parts = t.props.filePath.split("/");
        const parentDir = parts.length >= 2 ? parts[parts.length - 2] : undefined;
        suffixMap.set(t.id, parentDir);
      }
    }
    return suffixMap;
  }, [tabs]);

  const diffTabRefSuffix = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tabs) {
      if (t.type === "editor.diff") {
        map.set(t.id, formatDiffRefPair(t.props.leftRef, t.props.rightRef));
      }
    }
    return map;
  }, [tabs]);

  return (
    <div
      ref={barRef}
      role="status"
      aria-live="polite"
      {...{ [DND_TAB_BAR_ATTR]: "" }}
      className={TAB_STRIP_CLASS}
    >
      <RadixTabs.Root
        value={activeTabId ?? ""}
        onValueChange={onSelectTab}
        className="flex items-center h-full w-full min-w-0"
      >
        <TabStrip
          ids={sortedIds}
          activeId={activeTabId}
          listRef={tabsListRef}
          renderHidden={(id) => {
            const tab = tabs.find((candidate) => candidate.id === id);
            if (!tab) return null;
            const suffix = diffTabRefSuffix.get(id) ?? externalTabParentDir.get(id);
            return (
              <>
                <TabIcon tab={tab} />
                <span className="truncate">{suffix ? `${tab.title} · ${suffix}` : tab.title}</span>
              </>
            );
          }}
          onSelectHidden={(id) => {
            onSelectTab(id);
            requestTabFocus(id);
          }}
          newTab={
            <DropdownMenuRoot>
              <DropdownMenuTrigger>
                <NewTabButton />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                side="bottom"
                sideOffset={4}
                onCloseAutoFocus={(e) => e.preventDefault()}
              >
                <DropdownMenuItem onSelect={() => onNewUntitledTab()}>
                  <FilePlus aria-hidden className="size-3.5 mr-1.5 shrink-0" />
                  <span className="flex-1">{t("tabBar.new_file")}</span>
                  <DropdownMenuShortcut>{shortcutFor(COMMANDS.fileNew)}</DropdownMenuShortcut>
                </DropdownMenuItem>
                <NewTerminalMenuItems
                  workspaceId={workspaceId}
                  shortcut={shortcutFor(COMMANDS.terminalNew)}
                  onOpen={onNewTerminalTab}
                />
                <DropdownMenuItem onSelect={() => onNewBrowserTab()}>
                  <Globe aria-hidden className="size-3.5 mr-1.5 shrink-0" />
                  <span className="flex-1">{t("tabBar.new_browser")}</span>
                </DropdownMenuItem>
                {browserProfiles.map((profile) => (
                  <DropdownMenuItem
                    key={profile.id}
                    onSelect={() => onNewBrowserTab(profilePartition(profile.id))}
                  >
                    <Globe aria-hidden className="size-3.5 mr-1.5 shrink-0" />
                    <span className="flex-1">
                      {t("tabBar.new_browser_profile", { name: profile.name })}
                    </span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem onSelect={() => onNewBrowserTab(PRIVATE_BROWSER_PARTITION)}>
                  <EyeOff aria-hidden className="size-3.5 mr-1.5 shrink-0" />
                  <span className="flex-1">{t("tabBar.new_private_browser")}</span>
                </DropdownMenuItem>
                <NewChatMenuItems
                  workspaceId={workspaceId}
                  agent="claude"
                  onOpen={onNewClaudeTab}
                />
                <NewChatMenuItems workspaceId={workspaceId} agent="codex" onOpen={onNewCodexTab} />
                <DropdownMenuItem onSelect={() => onShowAgentList()}>
                  <Bot aria-hidden className="size-3.5 mr-1.5 shrink-0" />
                  <span className="flex-1">{t("tabBar.agent_list")}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenuRoot>
          }
        >
          {sortedTabs.map((tab) => (
            <TabItem
              key={tab.id}
              workspaceId={workspaceId}
              leafId={leafId}
              tab={tab}
              displayTitle={tab.title}
              parentDirSuffix={diffTabRefSuffix.get(tab.id) ?? externalTabParentDir.get(tab.id)}
              onCloseTab={onCloseTab}
              onTabContextMenu={onTabContextMenu}
            />
          ))}

          {insertion && (
            <div
              aria-hidden
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-primary"
              style={{ left: insertion.x, transform: "translateX(-1px)" }}
            />
          )}
        </TabStrip>
      </RadixTabs.Root>
    </div>
  );
}
