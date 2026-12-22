import { memo } from "react";
import type { ActivityByKey } from "@/services/agent-sessions/agents";
import type { AgentSession } from "@/services/agent-sessions/model";
import type { RowGroup } from "@/services/agent-sessions/rows";
import type { SessionCounts, SessionTreeNode } from "@/services/agent-sessions/session-tree";
import { useRowFacts } from "@/services/agent-sessions/use-row-facts";
import { useSessionParent } from "@/services/agent-sessions/use-session-parent";
import { type Agents, workspaceColor } from "@/services/agent-view/agents";
import { showInAgentView } from "@/services/agent-view/show";
import { useAgentViewStore } from "@/state/stores/agent-view";
import { cn } from "@/utils/cn";
import type { SessionActivity } from "../../../shared/claude/activity";
import type { WorkspaceMeta } from "../../../shared/types/workspace";
import { AgentRows } from "../agent-list/agent-rows";
import { LocalSessionMenu } from "../agent-list/local-session-menu";
import { RowAnswer } from "../agent-list/row-answer";
import { type RowPlace, rowShellClass, SessionRowLines } from "../agent-list/session-row";
import { SessionSign, stateLabel, useDurationLabel } from "../agent-list/session-status";
import {
  FamilyFold,
  SessionTreeBranch,
  useParentCaption,
  visibleParentName,
} from "../agent-list/session-tree-rows";
import { AgentMark, useRowLine } from "../agent-list/status-view";
import { GoalRowLine } from "../chat/goal-bar";
import { PANEL_SHOWN_BG, PanelMark, panelPlaceOf } from "./panel-mark";
import {
  endSessionDrag,
  type SessionReorder,
  startSessionDrag,
  useSessionDrop,
} from "./session-drop";
import { SidebarDropIndicator } from "./sidebar-drop";

interface SessionBranchProps {
  node: SessionTreeNode;
  rootWorkspaceId: string;
  agents: Agents;
  activity: ActivityByKey;
  folded: ReadonlySet<string>;
  searching: boolean;
  group?: RowGroup;
  dragScope?: string;
  onReorder?: SessionReorder;
}

export function SessionBranch({
  node,
  rootWorkspaceId,
  agents,
  activity,
  folded,
  searching,
  group,
  dragScope,
  onReorder,
}: SessionBranchProps) {
  const { session } = node;
  const scope = dragScope ?? session.workspaceId;
  const { edge, dropProps } = useSessionDrop({ key: session.key, workspaceId: scope }, onReorder);
  const content = (
    <SessionTreeBranch
      node={node}
      folded={folded}
      searching={searching}
      groupIdle={group !== undefined}
      testPrefix="agent-sidebar"
      renderRow={(branchNode, collapsed) => {
        const current = branchNode.session;
        const placed = agents.byKey.get(current.key);
        const told =
          (group !== undefined && branchNode.depth === 0) ||
          current.workspaceId !== rootWorkspaceId;
        return (
          <AgentItem
            session={current}
            run={activity.get(current.key)}
            place={told && placed ? placeOf(placed) : undefined}
            dragScope={branchNode.depth === 0 ? scope : current.workspaceId}
            draggable={branchNode.depth === 0}
            parentName={visibleParentName(branchNode)}
            parentClosed={branchNode.parentClosed}
            familyCount={branchNode.count}
            collapsed={collapsed}
            counts={branchNode.counts}
          />
        );
      }}
    />
  );
  if (!onReorder) return content;
  return (
    <div className="relative" {...dropProps}>
      <SidebarDropIndicator edge={edge} />
      {content}
    </div>
  );
}

const AgentItem = memo(function AgentItem({
  session,
  run,
  place,
  dragScope,
  draggable,
  parentName,
  parentClosed,
  familyCount,
  collapsed,
  counts,
}: {
  session: AgentSession;
  run: SessionActivity | undefined;
  place?: RowPlace;
  dragScope: string;
  draggable: boolean;
  parentName?: string;
  parentClosed?: true;
  familyCount: number;
  collapsed: boolean;
  counts: SessionCounts;
}) {
  const key = session.key;
  const where = useAgentViewStore((s) => panelPlaceOf(s.root, key));
  const duration = useDurationLabel(session.since);
  const facts = useRowFacts(session, run);
  const preview = useRowLine(session, facts);
  const show = () => showInAgentView(session.workspaceId, session.tabId);
  const hover = (on: boolean) => useAgentViewStore.getState().setHovered(on ? key : null);
  const { open } = useSessionParent(parentClosed ? session.parent : undefined);
  const closed = parentClosed && !open;
  const parent = useParentCaption(open?.title || parentName, session.parent?.device, closed);
  const attention = session.phase === "attention";
  return (
    <LocalSessionMenu session={session}>
      <div
        className={rowShellClass({ attention, selected: where === "shown" && PANEL_SHOWN_BG })}
        onPointerEnter={() => hover(true)}
        onPointerLeave={() => hover(false)}
        data-testid="agent-sidebar-item"
        data-session-key={key}
      >
        {where && <PanelMark where={where} testId="agent-sidebar-panel" />}
        <button
          type="button"
          draggable={draggable}
          aria-label={session.title}
          onClick={show}
          data-agent-row=""
          onDragStart={
            draggable ? (e) => startSessionDrag(e, { key, workspaceId: dragScope }) : undefined
          }
          onDragEnd={draggable ? endSessionDrag : undefined}
          className="absolute inset-0 rounded-(--radius-raised) outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
        <SessionRowLines
          icon={<AgentMark session={session} />}
          title={session.title}
          sign={<SessionSign session={session} facts={facts} testId="agent-sidebar-state" />}
          time={duration}
          timeHint={stateLabel(session)}
          urgent={attention && session.state !== "error"}
          place={place}
          placeTestId={
            place?.kind === "branch" ? "agent-sidebar-branch" : "agent-sidebar-workspace"
          }
          parent={
            parent && (
              <span
                className={cn("max-w-40 min-w-0 shrink-[2] truncate", closed && "opacity-70")}
                title={parent.hint}
                data-testid="agent-sidebar-parent"
              >
                {parent.label}
              </span>
            )
          }
          preview={preview}
          family={
            familyCount > 0 && (
              <FamilyFold
                session={session}
                count={familyCount}
                collapsed={collapsed}
                counts={counts}
                testPrefix="agent-sidebar"
              />
            )
          }
        />
        {attention && <RowAnswer session={session} activity={run} testId="agent-sidebar-answer" />}
        {session.kind !== "terminal" && (
          <div className="pointer-events-none relative">
            <GoalRowLine workspaceId={session.workspaceId} tabId={session.tabId} />
          </div>
        )}
        <AgentRows
          agents={run?.agents ?? []}
          selectedId={undefined}
          onSelect={show}
          className="relative mt-0.5 pl-4"
        />
      </div>
    </LocalSessionMenu>
  );
});

function placeOf({
  workspace,
  root,
}: {
  readonly workspace: WorkspaceMeta;
  readonly root: WorkspaceMeta;
}): RowPlace {
  const branch = workspace.task?.branch;
  if (branch) return { kind: "branch", name: branch, hint: `${root.name} · ${branch}` };
  return {
    kind: "workspace",
    name: workspace.name,
    color: workspaceColor(root.id, root.color),
    hint: workspace.id === root.id ? root.name : `${root.name} · ${workspace.name}`,
  };
}
