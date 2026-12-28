import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceMeta } from "../../../shared/types/workspace";
import type { WorkspaceColor } from "../../../shared/types/workspace-color";
import { useSettingsUIStore } from "../../state/stores/settings-ui";
import { WorkspaceProfileMenu } from "../agent-profiles/workspace-profile-menu";
import {
  ContextMenuAction,
  ContextMenuContent,
  ContextMenuItems,
  ContextMenuSeparator,
} from "../ui/context-menu";
import type { ContextMenuHandoff } from "../ui/use-context-menu-handoff";
import { WorkspaceColorMenu } from "./workspace-color-menu";

export interface WorkspaceEdits {
  handoff: ContextMenuHandoff;
  onTogglePin: () => void;
  onRename: () => void;
  onColor: (color: WorkspaceColor) => void;
}

export function WorkspaceEditMenu({
  pinned,
  color,
  handoff,
  onTogglePin,
  onRename,
  onColor,
  children,
}: WorkspaceEdits & { pinned: boolean; color: WorkspaceColor; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <ContextMenuContent onCloseAutoFocus={handoff.onCloseAutoFocus}>
      <ContextMenuItems
        items={[
          {
            kind: "item",
            label: pinned ? t("sidebar.unpin") : t("sidebar.pin_to_top"),
            onSelect: onTogglePin,
          },
          {
            kind: "item",
            label: t("sidebar.rename"),
            onSelect: () => handoff.defer(onRename),
          },
        ]}
      />
      <WorkspaceColorMenu color={color} onSelect={onColor} />
      {children}
    </ContextMenuContent>
  );
}

export function WorkspaceMenuContent({
  workspace,
  handoff,
  dismiss,
  ...edits
}: WorkspaceEdits & {
  workspace: WorkspaceMeta;
  dismiss?: { disabled: boolean; onSelect: () => void };
}) {
  const { t } = useTranslation();
  return (
    <WorkspaceEditMenu
      {...edits}
      handoff={handoff}
      pinned={workspace.pinned}
      color={workspace.color}
    >
      <WorkspaceProfileMenu workspace={workspace} />
      {!workspace.task && (
        <ContextMenuAction
          onSelect={() =>
            handoff.defer(() =>
              useSettingsUIStore
                .getState()
                .openInstructions({ kind: "workspace", id: workspace.id }),
            )
          }
        >
          {t("settings:instructions.workspaceMenu")}
        </ContextMenuAction>
      )}
      {dismiss && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItems
            items={[
              {
                kind: "item",
                label: t("sidebar.dismiss_notification"),
                disabled: dismiss.disabled,
                onSelect: dismiss.onSelect,
              },
            ]}
          />
        </>
      )}
    </WorkspaceEditMenu>
  );
}
