import { Check, FileDiff } from "lucide-react";
import { memo, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import type { SessionActivity } from "../../../shared/claude/activity";
import type { WorkspaceMeta } from "../../../shared/types/workspace";
import { showChanges } from "../../services/agent-sessions/actions";
import type { ActivityByKey } from "../../services/agent-sessions/agents";
import {
  type AgentSession,
  allSessions,
  type SessionFamily,
} from "../../services/agent-sessions/model";
import { compareStatusTime, ROW_GROUPS } from "../../services/agent-sessions/rows";
import {
  type SessionTreeNode,
  searchSessionTree,
  sessionTree,
  treeSessions,
} from "../../services/agent-sessions/session-tree";
import type { WorktreeChanges } from "../../services/agent-sessions/use-family";
import { markRead } from "../../services/agent-sessions/use-inbox";
import { useRowFacts } from "../../services/agent-sessions/use-row-facts";
import { orderSessions } from "../../services/agent-view/order";
import { statusTrees } from "../../services/agent-view/sidebar-tree";
import { useAgentViewStore } from "../../state/stores/agent-view";
import { useUIStore } from "../../state/stores/ui";
import { Button } from "../ui/button";
import { AgentRows } from "./agent-rows";
import { LocalSessionMenu } from "./local-session-menu";
import { RowAnswer } from "./row-answer";
import { type AgentListSelection, isSessionSelected } from "./selection";
import { SessionProfileMark } from "./session-profile";
import { rowShellClass, SessionRowLines } from "./session-row";
import { SessionSign, stateLabel, useDurationLabel } from "./session-status";
import { FamilyFold, SessionTreeBranch, useNodeParentCaption } from "./session-tree-rows";

export { GROUP_STATE, GROUP_TINT } from "./session-status";

import { AgentMark, useRowLine } from "./row-line";
import { ListNote, StatusSections } from "./status-sections";

export { AgentMark, ToolIcon, useRowLine } from "./row-line";
export {
  ListNote,
  StatusGroupHeading,
  type StatusSection,
  StatusSections,
} from "./status-sections";

interface StatusViewProps {
  family: SessionFamily;
  changes: ReadonlyMap<string, WorktreeChanges>;
  activity: ActivityByKey;
  selection: AgentListSelection | null;
  onSelect: (selection: AgentListSelection, from: HTMLElement) => void;
  query: string;
}

let lastRevealed: string | undefined;

export function StatusView({
  family,
  changes,
  activity,
  selection,
  onSelect,
  query,
}: StatusViewProps) {
  const { t } = useTranslation();
  const folds = useUIStore((s) => s.agentListFoldedGroups);
  const familyFolds = useAgentViewStore((s) => s.folded);
  const order = useAgentViewStore((s) => s.order);
  const tree = useMemo(() => sessionTree(allSessions(family)), [family]);
  const byStatus = useMemo(() => statusTrees(searchSessionTree(tree, query)), [tree, query]);
  const worktreeOf = (session: AgentSession) =>
    family.worktrees.find((w) => w.workspace.id === session.workspaceId);
  const searching = query.trim() !== "";

  const groups = ROW_GROUPS.map((group) => ({
    group,
    rows: orderSessions(
      byStatus[group]
        .map((node) => ({ key: node.session.key, node }))
        .sort((a, b) => compareStatusTime(group, a.node.since, b.node.since)),
      order[`status:${group}`],
    ).map(({ node }) => node),
  }));
  return (
    <StatusSections
      searching={searching}
      empty={<ListNote>{searching ? t("agentList.list.no_match") : t("agentList.none")}</ListNote>}
      testId="agent-list-status-view"
      sections={groups.map(({ group, rows }) => ({
        group,
        count: rows.length,
        folded: !searching && folds.has(group),
        onToggle: () => useUIStore.getState().toggleAgentListGroup(group),
        onMarkRead:
          group === "done"
            ? () =>
                markRead(
                  [...treeSessions(rows)].flatMap((session) => {
                    const workspace = worktreeOf(session)?.workspace;
                    return workspace ? [{ workspace, session }] : [];
                  }),
                )
            : undefined,
        body: () =>
          rows.map((root) => (
            <SessionTreeBranch
              key={root.session.key}
              node={root}
              folded={familyFolds}
              searching={searching}
              groupIdle
              testPrefix="agent-list"
              renderRow={(node, collapsed) => {
                const { session } = node;
                const worktree = worktreeOf(session);
                return (
                  <SessionRow
                    node={node}
                    collapsed={collapsed}
                    workspace={worktree?.workspace}
                    branch={
                      worktree && !worktree.isRoot
                        ? (worktree.branch ??
                          worktree.workspace.task?.branch ??
                          changes.get(session.workspaceId)?.branch)
                        : undefined
                    }
                    changed={changes.get(session.workspaceId)?.files.length ?? 0}
                    activity={activity.get(session.key)}
                    selected={isSessionSelected(selection, session.key)}
                    selectedAgentId={
                      selection?.kind === "agent" && selection.key === session.key
                        ? selection.agentId
                        : undefined
                    }
                    onSelect={onSelect}
                  />
                );
              }}
            />
          )),
      }))}
    />
  );
}

const SessionRow = memo(function SessionRow({
  node,
  collapsed,
  workspace,
  branch,
  changed,
  activity,
  selected,
  selectedAgentId,
  onSelect: select,
}: {
  node: SessionTreeNode;
  collapsed: boolean;
  workspace: WorkspaceMeta | undefined;
  branch: string | undefined;
  changed: number;
  activity: SessionActivity | undefined;
  selected: boolean;
  selectedAgentId: string | undefined;
  onSelect: StatusViewProps["onSelect"];
}) {
  const { t } = useTranslation();
  const { session, count } = node;
  const group = session.phase;
  const facts = useRowFacts(session, activity);
  const parent = useNodeParentCaption(node);
  const preview = useRowLine(session, facts);
  const onSelect = (from: HTMLElement) => select({ kind: "session", key: session.key }, from);
  const onSelectAgent = (agentId: string, from: HTMLElement) =>
    select({ kind: "agent", key: session.key, agentId }, from);
  const duration = useDurationLabel(session.since);
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected || selectedAgentId !== undefined || lastRevealed === session.key) return;
    lastRevealed = session.key;
    rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected, selectedAgentId, session.key]);
  const told = [
    session.title,
    duration,
    facts.context !== undefined && `${t("agentList.list.context")} ${facts.context}%`,
    facts.todos && `${t("agentList.detail.todos")} ${facts.todos.done}/${facts.todos.total}`,
    facts.subagents > 0 && `${t("agentList.list.subagents")} ${facts.subagents}`,
  ].filter(Boolean);
  return (
    <LocalSessionMenu session={session}>
      <div
        ref={rowRef}
        className={cn(
          "group/row",
          rowShellClass({
            attention: group === "attention",
            selected: selected && "bg-[var(--sidebar-item-selected-bg)]",
          }),
          selected && "border-[var(--state-selected-indicator)]",
        )}
        data-testid="agent-list-row"
        data-session-key={session.key}
      >
        <button
          type="button"
          aria-pressed={selected}
          aria-label={session.title}
          onClick={(event) => onSelect(event.currentTarget)}
          className="absolute inset-0 rounded-(--radius-raised) outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
        <SessionRowLines
          icon={<AgentMark session={session} />}
          title={session.title}
          titleHint={told.join(" · ")}
          sign={
            <>
              <SessionProfileMark session={session} nameClassName="@max-xs/agents:hidden" />
              <SessionSign session={session} facts={facts} />
            </>
          }
          time={duration}
          timeHint={stateLabel(session)}
          urgent={group === "attention" && session.state !== "error"}
          actions={
            group === "done" && (
              <ResultActions session={session} workspace={workspace} changed={changed} />
            )
          }
          place={branch ? { kind: "branch", name: branch } : undefined}
          placeTestId="agent-list-branch"
          parent={parent}
          preview={preview}
          family={
            count > 0 && (
              <FamilyFold
                session={session}
                count={count}
                collapsed={collapsed}
                counts={node.counts}
                testPrefix="agent-list"
              />
            )
          }
        />
        {group === "attention" && <RowAnswer session={session} activity={activity} />}
        <AgentRows
          agents={activity?.agents ?? []}
          selectedId={selectedAgentId}
          onSelect={onSelectAgent}
          className="relative mt-1"
        />
      </div>
    </LocalSessionMenu>
  );
});

function ResultActions({
  session,
  workspace,
  changed,
}: {
  session: AgentSession;
  workspace: WorkspaceMeta | undefined;
  changed: number;
}) {
  const { t } = useTranslation();
  return (
    <>
      {changed > 0 && (
        <Button
          size="sm"
          variant="outline"
          className="h-6 gap-1 px-1.5 text-app-micro"
          tooltip={t("agentList.detail.show_changes")}
          onClick={() => showChanges(session.workspaceId)}
        >
          <FileDiff aria-hidden className="size-3.5" />
          <span className="tabular-nums">{changed}</span>
        </Button>
      )}
      {workspace && (
        <Button
          size="icon-sm"
          variant="ghost"
          className="size-6"
          tooltip={t("agentList.list.mark_read")}
          onClick={() => markRead([{ workspace, session }])}
        >
          <Check aria-hidden className="size-3.5" />
        </Button>
      )}
    </>
  );
}
