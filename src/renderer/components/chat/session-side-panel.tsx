import { useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ChatPanel } from "../../../../packages/remote-protocol/src/view";
import { isUnder } from "../../../shared/fs/relative-path";
import type { ChatItem, ChatModel, ToolCall } from "../../services/chat/model";
import { type AgentRow, type AgentStatus, agentsOf } from "../../services/chat/panel";
import { type ActivityRow, activityOf, type JobLike } from "../../services/chat/running";
import { hiddenAgents, type RestOfWork } from "../../services/remote/peer-work";
import { cn } from "../../utils/cn";
import { useChatLinks } from "./chat-links";
import type { TabGoal } from "./goal-bar";
import { ActivitySections } from "./running-section";

export {
  Field,
  formatCost,
  PanelContext,
  PanelEnv,
  PanelGoal,
  PanelUsage,
  TextButton,
} from "./panel-env";
export { JobButton, JobOutputView, useJobOutput } from "./panel-jobs";
export { ChangedRow, PanelChanged, ResultsSection, TodosSection } from "./panel-results";
export { Meter } from "./usage-meter-row";

import { PanelContext, PanelEnv, PanelGoal, PanelUsage } from "./panel-env";
import { JobDetail } from "./panel-jobs";
import { PanelChanged, ResultsSection, TodosSection } from "./panel-results";

const NO_JOBS: ChatPanel["tasks"] = [];

export type RemotePanelPart = "status" | "context" | "usage" | "jobs" | "changes" | "mcp";

export interface RemotePanelAsk {
  part: RemotePanelPart;
  seq: number;
  id?: string;
}

const AGENT_STATUSES: ReadonlySet<string> = new Set(["running", "completed", "failed", "stopped"]);

export function remoteAgentsOf(panel: ChatPanel | undefined, model: ChatModel): AgentRow[] {
  const known = new Map(agentsOf(model).map((row) => [row.toolUseId, row]));
  if (panel) {
    for (const [id, row] of known) {
      if (row.status === "running") known.set(id, { ...row, status: "stopped" });
    }
  }
  const rows: AgentRow[] = [];
  for (const agent of panel?.agents ?? []) {
    const seen = known.get(agent.toolUseId);
    known.delete(agent.toolUseId);
    const status = (AGENT_STATUSES.has(agent.status) ? agent.status : "stopped") as AgentStatus;
    rows.push({
      ...(seen ?? { toolCount: 0, teammate: false }),
      toolUseId: agent.toolUseId,
      description: agent.description || seen?.description || "",
      ...(agent.prompt ? { prompt: agent.prompt } : {}),
      status,
      ...(agent.startedAt !== undefined ? { startedAt: agent.startedAt } : {}),
      ...(agent.endedAt !== undefined ? { endedAt: agent.endedAt } : {}),
    });
  }
  return [...rows, ...known.values()];
}

export interface PanelScope {
  agent: "claude" | "codex";
  foldKey: string;
  computer: string;
  cwd: string;
  rootPath: string;
  workspaceId: string;
  profile?: string;
}

export interface PanelNeedsVersion {
  context?: string;
  usage?: string;
  stop?: string;
}

export interface SessionPanelProps {
  scope: PanelScope;
  panel: ChatPanel | undefined;
  model: ChatModel;
  history?: { items: ChatItem[]; tools: Record<string, ToolCall> } | null;
  agents?: readonly AgentRow[];
  runs?: readonly AgentRow[];
  rest?: RestOfWork;
  controls: boolean;
  onShowAgent: (toolUseId: string) => void;
  onShowCall?: (toolUseId: string) => void;
  onCompact?: () => void | Promise<void>;
  onStopTask?: (taskId: string) => void;
  onStopRun?: (runId: string) => void;
  onBackground?: (toolUseId: string) => void;
  onRemoteControl?: (enabled: boolean) => Promise<void>;
  onForkSession?: () => void;
  onRefreshAccount?: () => Promise<void>;
  onSectionOpen?: (part: "usage") => void;
  openAgain?: boolean;
  needsVersion?: PanelNeedsVersion;
  reveal?: RemotePanelAsk | null;
  onRevealed?: (seq: number) => void;
  goal?: TabGoal | null;
  signedOut?: boolean;
  contextUsed?: number;
  branch?: string | null;
  mcp?: React.ReactNode;
  conversations?: React.ReactNode;
  className?: string;
  testId?: string;
}

export function SessionSidePanel({
  scope,
  panel,
  model,
  history,
  agents: givenAgents,
  runs = [],
  rest,
  controls,
  onShowAgent,
  onShowCall,
  onCompact,
  onStopTask,
  onStopRun,
  onBackground,
  onRemoteControl,
  onForkSession,
  onRefreshAccount,
  onSectionOpen,
  openAgain,
  needsVersion,
  reveal,
  onRevealed,
  goal,
  signedOut,
  contextUsed,
  branch,
  mcp,
  conversations,
  className,
  testId,
}: SessionPanelProps) {
  const { t } = useTranslation();
  const links = useChatLinks();
  const { foldKey, cwd, rootPath, workspaceId } = scope;
  const agents = useMemo(
    () => givenAgents ?? [...remoteAgentsOf(panel, model), ...runs],
    [givenAgents, panel, model, runs],
  );
  const jobs = panel?.tasks ?? NO_JOBS;
  const { permissions, running: turnRunning } = model;
  const waiting = useMemo(
    () => new Set(permissions.flatMap((p) => (p.toolUseId ? [p.toolUseId] : []))),
    [permissions],
  );
  const activity = useMemo(
    () =>
      activityOf({ agents, jobs, tools: model.tools, items: model.items, waiting, turnRunning }),
    [agents, jobs, model.tools, model.items, waiting, turnRunning],
  );
  const items = useMemo(
    () => (history ? [...history.items, ...model.items] : model.items),
    [history, model.items],
  );
  const tools = useMemo(
    () => (history ? { ...history.tools, ...model.tools } : model.tools),
    [history, model.tools],
  );
  const asked = (part: RemotePanelPart) => (reveal?.part === part ? reveal.seq : undefined);
  const latest = useRef({ tools, controls, onShowAgent, onShowCall, onStopTask, onStopRun });
  latest.current = { tools, controls, onShowAgent, onShowCall, onStopTask, onStopRun };
  const openRow = useCallback((row: ActivityRow) => {
    const { onShowAgent, onShowCall } = latest.current;
    if (row.agent) onShowAgent(row.agent.toolUseId);
    else if (row.call) onShowCall?.(row.call.id);
  }, []);
  const stopOf = useCallback(
    (row: ActivityRow): (() => void) | undefined => {
      const { controls, onStopTask, onStopRun } = latest.current;
      if (!controls || row.status !== "running") return undefined;
      const run = row.agent?.run;
      if (run) return onStopRun && (() => onStopRun(run.id));
      const taskId =
        row.job?.taskId ??
        row.agent?.taskId ??
        Object.values(model.tasks).find((task) => task.toolUseId === row.key)?.taskId;
      return taskId && onStopTask ? () => onStopTask(taskId) : undefined;
    },
    [model.tasks],
  );
  const jobDetail = useCallback(
    (job: JobLike) => (
      <JobDetail
        job={job as ChatPanel["tasks"][number]}
        tools={latest.current.tools}
        workspaceId={workspaceId}
        rootPath={rootPath}
        onShowCall={latest.current.onShowCall}
        onOpenFile={links?.openFile}
      />
    ),
    [workspaceId, rootPath, links],
  );

  return (
    <aside
      className={cn("app-scrollbar flex flex-col overflow-y-auto bg-background", className)}
      aria-label={t("chat.panel.aria")}
      data-testid={testId}
    >
      <PanelEnv
        scope={scope}
        panel={panel}
        model={model}
        controls={controls}
        branch={isUnder(cwd, rootPath) ? branch : null}
        signedOut={signedOut}
        onRemoteControl={onRemoteControl}
        onForkSession={onForkSession}
        onRefreshAccount={onRefreshAccount}
        reveal={asked("status")}
        onRevealed={onRevealed}
      />
      <PanelContext
        agent={scope.agent}
        panel={panel}
        busy={model.running}
        controls={controls}
        contextUsed={contextUsed}
        needsVersion={needsVersion?.context}
        onCompact={onCompact}
        reveal={asked("context")}
        onRevealed={onRevealed}
      />
      <PanelUsage
        panel={panel}
        needsVersion={needsVersion?.usage}
        onOpen={onSectionOpen ? () => onSectionOpen("usage") : undefined}
        openAgain={openAgain}
        reveal={asked("usage")}
        onRevealed={onRevealed}
      />
      <PanelGoal goal={goal} />
      <TodosSection todos={panel?.todos ?? []} />
      <ActivitySections
        activity={activity}
        rest={rest}
        agentsHidden={hiddenAgents(rest, panel, agents)}
        foldKey={foldKey}
        reveal={reveal?.part === "jobs" ? reveal : undefined}
        onRevealed={onRevealed}
        onOpen={openRow}
        stopOf={stopOf}
        stopNote={needsVersion?.stop}
        onBackground={controls ? onBackground : undefined}
        jobDetail={jobDetail}
      />
      {conversations}
      <ResultsSection
        items={items}
        tools={tools}
        given={panel?.results}
        cwd={cwd}
        workspaceId={workspaceId}
        rootPath={rootPath}
      />
      <PanelChanged
        panel={panel}
        tools={tools}
        cwd={cwd}
        workspaceId={workspaceId}
        reveal={asked("changes")}
        onRevealed={onRevealed}
      />
      {mcp}
    </aside>
  );
}
