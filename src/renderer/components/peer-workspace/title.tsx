import { useTranslation } from "react-i18next";
import type { RemoteSession, RemoteWorkspace } from "../../../../packages/remote-protocol/src/rpc";
import { selectPeerWorkspace } from "../../state/operations/workspace-selection";
import type { PeerWorkspaceTarget } from "../../state/stores/peer-workspace";
import { branchLabel } from "../workbench/branch-label";
import { cardGlyph } from "../workbench/card-preview";
import { TaskSwitcherItem, TaskSwitcherView } from "../workbench/task-switcher-view";
import { showPeerAgentList } from "./agent-list-panel";
import { PeerDeviceIcon } from "./sidebar";
import { peerWorkspaceStatus } from "./workspace-status";

export function PeerWorkspaceTitle({
  target,
  workspaces,
  sessions,
  canSelectTask,
  maxWidth,
}: {
  target: PeerWorkspaceTarget;
  workspaces?: readonly RemoteWorkspace[];
  sessions?: readonly RemoteSession[];
  canSelectTask: boolean;
  maxWidth?: number;
}) {
  const { t } = useTranslation();
  const { workspace, deviceName, platform } = target;
  const parentId = workspace.parentId ?? workspace.id;
  const listed = workspaces?.filter((item) => item.id === parentId || item.parentId === parentId);
  const choices: readonly RemoteWorkspace[] = listed?.length ? listed : [workspace];
  const root = choices.find((item) => item.id === parentId);
  const isTask = workspace.parentId !== undefined;
  const rootName = root?.name ?? (isTask ? undefined : workspace.name);

  return (
    <TaskSwitcherView
      rootName={rootName}
      taskName={isTask ? workspace.name : undefined}
      maxWidth={maxWidth}
      badge={
        <span
          className="inline-flex h-[18px] min-w-0 items-center gap-1 rounded-full border border-border px-1.5 text-app-micro text-muted-foreground"
          title={`${deviceName} · ${t("peerWorkspace.readOnly")}`}
        >
          <PeerDeviceIcon platform={platform} className="size-3 shrink-0" />
          <span className="max-w-32 truncate">{deviceName}</span>
        </span>
      }
      items={choices.map((item) => (
        <TaskSwitcherItem
          key={item.id}
          name={item.name}
          active={item.id === workspace.id}
          glyph={cardGlyph(
            sessions ? peerWorkspaceStatus(sessions, new Set([item.id])) : null,
            null,
            null,
          )}
          branch={branchLabel(t, item.git) || null}
          disabled={!canSelectTask && item.id !== workspace.id}
          onSelect={() => selectPeerWorkspace({ ...target, workspace: item, workspaceId: item.id })}
        />
      ))}
      onShowAgentList={() => showPeerAgentList(target)}
    />
  );
}
