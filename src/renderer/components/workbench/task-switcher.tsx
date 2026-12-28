import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceMeta } from "../../../shared/types/workspace";
import { showAgentList } from "../../services/agent-sessions/actions";
import { useCodexWorkspaceStatus } from "../../services/agent-sessions/use-codex-status";
import { activateWorkspace } from "../../state/operations/workspace-selection";
import {
  selectWorkspaceAggregateStatus,
  useClaudeStatusStore,
  WORKSPACE_VISIBLE_STATUSES,
} from "../../state/stores/claude-status";
import { useGitStore } from "../../state/stores/git/index";
import { NO_PORTS, usePortsStore } from "../../state/stores/ports";
import { useTaskUIStore } from "../../state/stores/task-ui";
import { tasksOf, useWorkspacesStore } from "../../state/stores/workspaces";
import { DropdownMenuItem } from "../ui/dropdown-menu";
import { cardGlyph } from "./card-preview";
import { TaskSwitcherItem, TaskSwitcherView } from "./task-switcher-view";

interface TaskSwitcherProps {
  active: WorkspaceMeta;
  label: (workspace: WorkspaceMeta) => string;
  maxWidth?: number;
}

export function TaskSwitcher({ active, label, maxWidth }: TaskSwitcherProps) {
  const { t } = useTranslation();
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const rootId = active.task?.parentId ?? active.id;
  const root = workspaces.find((w) => w.id === rootId) ?? active;
  const tasks = useMemo(() => tasksOf(workspaces, rootId), [workspaces, rootId]);

  return (
    <TaskSwitcherView
      rootName={label(root)}
      taskName={active.task ? active.name : undefined}
      maxWidth={maxWidth}
      items={[root, ...tasks].map((task) => (
        <TaskItem key={task.id} workspace={task} active={active.id === task.id} />
      ))}
      onShowAgentList={() => showAgentList(active.id)}
    >
      <DropdownMenuItem onSelect={() => useTaskUIStore.getState().openNewTask(root.id)}>
        {t("task.new")}
      </DropdownMenuItem>
      {active.task && (
        <DropdownMenuItem onSelect={() => useTaskUIStore.getState().openRemoveTask(active.id)}>
          {t("task.remove_current")}
        </DropdownMenuItem>
      )}
    </TaskSwitcherView>
  );
}

function TaskItem({ workspace, active }: { workspace: WorkspaceMeta; active: boolean }) {
  const gitBranch = useGitStore((s) => {
    const session = s.sessions.get(workspace.id);
    return session?.branchInfo?.current ?? session?.status?.branch?.current ?? null;
  });
  const tabs = useClaudeStatusStore((s) => s.byWorkspace[workspace.id]);
  const status = useMemo(() => {
    if (tabs === undefined) return null;
    const aggregate = selectWorkspaceAggregateStatus(
      { byWorkspace: { [workspace.id]: tabs } } as Parameters<
        typeof selectWorkspaceAggregateStatus
      >[0],
      workspace.id,
    );
    return aggregate && WORKSPACE_VISIBLE_STATUSES.includes(aggregate.status)
      ? aggregate.status
      : null;
  }, [tabs, workspace.id]);
  const codexStatus = useCodexWorkspaceStatus([workspace.id]);
  const ports = usePortsStore((s) => s.byWorkspace[workspace.id] ?? NO_PORTS);

  return (
    <TaskSwitcherItem
      name={workspace.name}
      active={active}
      glyph={cardGlyph(status, null, codexStatus)}
      branch={gitBranch ?? workspace.task?.branch ?? null}
      ports={ports}
      onSelect={() => activateWorkspace(workspace.id)}
    />
  );
}
