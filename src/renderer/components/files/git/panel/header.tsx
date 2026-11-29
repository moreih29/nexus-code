import type { ViewMode } from "../../../../../shared/types/panel";
import { GitMoreMenu, type GitMoreMenuProps } from "../more-menu";
import { GitHeaderBar } from "./header-bar";

interface GitHeaderProps extends GitMoreMenuProps {
  refreshing?: boolean;
  showViewToggle?: boolean;
  viewMode?: ViewMode;
  onViewModeChange?: (next: ViewMode) => void;
  hasAnyExpanded?: boolean;
  onToggleAllTrees?: () => void;
}

export function GitHeader({
  refreshing = false,
  showViewToggle = false,
  viewMode = "tree",
  onViewModeChange,
  hasAnyExpanded = false,
  onToggleAllTrees,
  ...menu
}: GitHeaderProps) {
  return (
    <GitHeaderBar
      disabled={menu.disabled ?? false}
      refreshing={refreshing}
      hasChanges={menu.hasChanges ?? false}
      showViewToggle={showViewToggle}
      viewMode={viewMode}
      onViewModeChange={onViewModeChange}
      hasAnyExpanded={hasAnyExpanded}
      onToggleAllTrees={onToggleAllTrees}
      onRefresh={menu.onRefresh}
    >
      <GitMoreMenu {...menu} />
    </GitHeaderBar>
  );
}
