import type { ReactNode } from "react";
import type { WorkspaceColor } from "../../../shared/types/workspace-color";
import { workspaceColor } from "../../services/agent-view/agents";
import { ContextMenuRoot, ContextMenuTrigger } from "../ui/context-menu";
import { useContextMenuHandoff } from "../ui/use-context-menu-handoff";
import type { WorkspaceEdits } from "../workbench/workspace-menu";
import { WorkspaceNameInput } from "../workbench/workspace-name-input";
import { useWorkspaceRename, type WorkspacePatch } from "../workbench/workspace-rename";
import {
  WorkspaceHeading,
  type WorkspaceHeadingFacts,
  type WorkspaceHeadingState,
} from "./workspace-heading";

export function EditableWorkspaceHeading({
  workspace,
  state,
  facts,
  update,
  renderMenu,
}: {
  workspace: { id: string; name: string; color: WorkspaceColor; pinned: boolean };
  state: WorkspaceHeadingState;
  facts: WorkspaceHeadingFacts;
  update: (patch: WorkspacePatch) => void;
  renderMenu: (actions: WorkspaceEdits) => ReactNode;
}) {
  const handoff = useContextMenuHandoff();
  const rename = useWorkspaceRename(workspace, update);
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger>
        <div>
          <WorkspaceHeading
            {...state}
            {...facts}
            color={workspaceColor(workspace.id, workspace.color)}
            nameInput={
              rename.renaming && (
                <WorkspaceNameInput
                  rename={rename}
                  className="m-0 min-w-0 flex-1 border-0 bg-transparent p-0 text-app-ui-sm font-medium text-foreground outline-none"
                />
              )
            }
          />
        </div>
      </ContextMenuTrigger>
      {renderMenu({
        handoff,
        onTogglePin: () => update({ pinned: !workspace.pinned }),
        onRename: rename.start,
        onColor: (color) => update({ color }),
      })}
    </ContextMenuRoot>
  );
}
