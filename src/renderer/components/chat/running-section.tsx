import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type Activity,
  type ActivityRow,
  activityParts,
  heldBack,
  type JobLike,
  sameEndedRows,
} from "../../services/chat/running";
import type { RestOfWork } from "../../services/remote/peer-work";
import { Section, useFold } from "./panel-section";

import { EndedFold, Fold, type RunningReveal, RunningRow } from "./running-rows";

export interface ActivitySectionsProps {
  activity: Activity;
  rest?: RestOfWork;
  agentsHidden?: number;
  foldKey: string;
  reveal?: RunningReveal;
  onRevealed?: (seq: number) => void;
  onOpen: (row: ActivityRow) => void;
  stopOf: (row: ActivityRow) => (() => void) | undefined;
  stopNote?: string;
  onBackground?: (toolUseId: string) => void;
  jobDetail: (job: JobLike) => React.ReactNode;
}

export function ActivitySections({
  activity,
  reveal,
  rest,
  agentsHidden,
  ...props
}: ActivitySectionsProps) {
  const { t } = useTranslation();
  const running = useShownRunning(activity.running);
  const parts = useMemo(
    () => activityParts({ running, ended: activity.ended }),
    [running, activity.ended],
  );
  const load = rest?.load;
  const loadCommands = useMemo(() => load && (() => void load("tasks")), [load]);
  const loadAgents = useMemo(() => load && (() => void load("agents")), [load]);
  return (
    <>
      <ActivitySection
        part="commands"
        title={t("chat.panel.jobs.title")}
        activity={parts.commands}
        reveal={reveal}
        missing={rest?.missing.tasks}
        loadRest={loadCommands}
        {...props}
      />
      <ActivitySection
        part="agents"
        title={t("chat.panel.agents.title")}
        activity={parts.agents}
        missing={rest?.missing.agents}
        hidden={agentsHidden}
        loadRest={loadAgents}
        {...props}
      />
    </>
  );
}

function useShownRunning(rows: ActivityRow[]): ActivityRow[] {
  const seen = useRef(new Map<string, number>());
  const [dues, setDues] = useState(0);
  const now = Date.now();
  const firstSeen = seen.current;
  for (const row of rows) if (row.call && !firstSeen.has(row.key)) firstSeen.set(row.key, now);
  if (firstSeen.size > 0) {
    const keys = new Set(rows.map((row) => row.key));
    for (const key of firstSeen.keys()) if (!keys.has(key)) firstSeen.delete(key);
  }
  const { shown, nextAt } = heldBack(rows, now, firstSeen);
  // biome-ignore lint/correctness/useExhaustiveDependencies: set again each time one falls due
  useEffect(() => {
    if (nextAt === undefined) return;
    const timer = setTimeout(() => setDues((n) => n + 1), Math.max(0, nextAt - Date.now()));
    return () => clearTimeout(timer);
  }, [nextAt, dues]);
  return shown;
}

const ActivitySection = memo(function ActivitySection({
  part,
  title,
  activity,
  foldKey,
  reveal,
  onRevealed,
  onOpen,
  stopOf,
  stopNote,
  onBackground,
  jobDetail,
  missing,
  hidden,
  loadRest,
}: Omit<ActivitySectionsProps, "activity" | "rest" | "agentsHidden"> & {
  missing?: number;
  hidden?: number;
  loadRest?: () => void;
  part: "commands" | "agents";
  title: string;
  activity: Activity;
}) {
  const { t } = useTranslation();
  const { running } = activity;
  const kept = useRef(activity.ended);
  if (!sameEndedRows(kept.current, activity.ended)) kept.current = activity.ended;
  const ended = kept.current;
  const asked = reveal?.id;
  const runningAsked = asked !== undefined && running.some((row) => row.job?.taskId === asked);
  const endedAsked = asked !== undefined && ended.some((row) => row.job?.taskId === asked);
  const bare = reveal !== undefined && !runningAsked && !endedAsked;
  const [runningOpen, setRunningOpen] = useFold(`${foldKey}:${part}:running`, true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each ask once
  useEffect(() => {
    if (runningAsked) setRunningOpen(true);
  }, [reveal?.seq]);
  return (
    <Section
      title={title}
      reveal={bare ? reveal?.seq : undefined}
      onRevealed={onRevealed}
      opened={runningAsked || endedAsked ? reveal?.seq : undefined}
    >
      <div className="flex flex-col" data-testid={`panel-${part}`}>
        <Fold
          label={t("chat.panel.running.title")}
          count={running.length}
          live
          open={runningOpen || runningAsked}
          onToggle={() => setRunningOpen(!runningOpen)}
          testId="panel-running"
        >
          {running.map((row) => (
            <RunningRow
              key={row.key}
              row={row}
              reveal={runningAsked && row.job?.taskId === asked ? reveal?.seq : undefined}
              onRevealed={onRevealed}
              onOpen={onOpen}
              stopOf={stopOf}
              stopNote={row.kind === "run" ? undefined : stopNote}
              onBackground={onBackground}
              jobDetail={jobDetail}
            />
          ))}
        </Fold>
        <EndedFold
          rows={ended}
          foldKey={`${foldKey}:${part}:ended`}
          opened={endedAsked || (bare && running.length === 0) ? reveal?.seq : undefined}
          reveal={endedAsked ? reveal : undefined}
          onRevealed={onRevealed}
          onOpen={onOpen}
          jobDetail={jobDetail}
          missing={missing}
          hidden={hidden}
          loadRest={loadRest}
        />
      </div>
    </Section>
  );
});
