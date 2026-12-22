import * as os from "node:os";
import * as path from "node:path";
import { app, powerMonitor } from "electron";
import type { Logger } from "../../shared/log/types";
import { machineHost } from "../features/system-stats/local";
import { vmStatUsed } from "../features/system-stats/parse";
import { closePersistence } from "../features/window";
import type { LiveAgentChannel } from "../features/workspace/manager-base";
import { noteCrashDumps } from "../infra/crash-dumps";
import { appErrors } from "../infra/recent-errors";
import { keepRecentErrors } from "../infra/recent-errors-file";
import {
  type AgentNote,
  appendResourceLine,
  memoryNote,
  quietMinutes,
  type ResourceSample,
  resourceWatch,
  sampleLine,
} from "../infra/resource-log";
import { watchRunEnd, watchSessionEnd } from "../infra/run-end";
import { beginRun, type Run } from "../infra/run-log";

const MB = 1_048_576;
const CENSUS_MS = 5_000;

export interface LiveAgents {
  liveAgentChannels(): LiveAgentChannel[];
}

interface Census {
  agent: { pid: number; rssBytes: number; heapBytes: number; goroutines: number };
  trees: Array<{
    kind: string;
    name?: string;
    workspaceId?: string;
    tabId?: string;
    pid: number;
    rssBytes: number;
    processes: number;
    programs?: Array<{
      name: string;
      under?: string;
      count: number;
      rssBytes: number;
      oldestSec: number;
    }>;
  }>;
}

const mb = (bytes: number): number => Math.round(bytes / MB);

async function freeMemory(): Promise<number> {
  const vmStat = await machineHost.vmStat();
  const used = vmStat === null ? null : vmStatUsed(vmStat);
  return used === null ? os.freemem() : Math.max(os.totalmem() - used, 0);
}

async function agentNotes(agents: LiveAgents): Promise<AgentNote[]> {
  const asked = agents.liveAgentChannels().map(async ({ workspaceId, where, channel }) => {
    try {
      const census = await channel.call<Census>("process.census", {}, { timeoutMs: CENSUS_MS });
      return [
        {
          workspaceId,
          where,
          pid: census.agent.pid,
          mb: mb(census.agent.rssBytes),
          heapMb: mb(census.agent.heapBytes),
          goroutines: census.agent.goroutines,
          trees: census.trees.map(({ rssBytes, programs, ...tree }) => ({
            ...tree,
            mb: mb(rssBytes),
            quietMin: quietMinutes(workspaceId, tree.tabId),
            programs: programs?.map(({ name, under, count, rssBytes, oldestSec }) => ({
              name,
              ...(under ? { under } : {}),
              oldestMin: Math.round(oldestSec / 60),
              count,
              mb: mb(rssBytes),
            })),
          })),
        },
      ];
    } catch {
      return [];
    }
  });
  return (await Promise.all(asked)).flat();
}

async function takeSample(agents: LiveAgents): Promise<ResourceSample> {
  const byType: Record<string, { count: number; mb: number }> = {};
  let appKb = 0;
  for (const metric of app.getAppMetrics()) {
    const kb = metric.memory.workingSetSize;
    appKb += kb;
    const entry = byType[metric.type] ?? { count: 0, mb: 0 };
    byType[metric.type] = { count: entry.count + 1, mb: entry.mb + Math.round(kb / 1024) };
  }
  const [free, notes] = await Promise.all([freeMemory(), agentNotes(agents)]);
  return {
    at: Date.now(),
    mainMb: mb(process.memoryUsage.rss()),
    appMb: Math.round(appKb / 1024),
    appByType: byType,
    freeMb: mb(free),
    totalMb: mb(os.totalmem()),
    agents: notes,
  };
}

export function startRunRecord(userData: string, logger: Logger, agents: LiveAgents): Run {
  const kept = keepRecentErrors(
    appErrors,
    path.join(userData, "recent-errors.json"),
    app.getVersion(),
    (message) => logger.warn(message),
  );
  process.on("exit", () => kept.flush());
  process.on("uncaughtException", () => kept.flush());
  const run = beginRun(path.join(userData, "running.json"), app.getVersion(), logger);
  if (run.cutShortSince !== null) appErrors.record("app", "previous_run_cut_short");
  noteCrashDumps(app.getPath("crashDumps"), run.cutShortSince, logger);
  const resourceFile = path.join(app.getPath("logs"), "resources.log");
  watchRunEnd({
    run,
    logger,
    quit: () => {
      closePersistence.askNothing();
      app.quit();
    },
    memory: async () => {
      const sample = await takeSample(agents);
      appendResourceLine(resourceFile, sampleLine(sample));
      const { warnings, reports, summary } = resourceWatch.note(sample);
      for (const warning of warnings) logger.warn(warning);
      for (const report of reports) {
        appErrors.recordState("app", "memory_high", undefined, report);
      }
      if (summary) logger.info(summary);
      return memoryNote(sample);
    },
    platform: process.platform,
    signals: process,
    power: powerMonitor,
  });
  if (process.platform === "win32") {
    app.on("browser-window-created", (_event, win) =>
      watchSessionEnd(win, run, logger, () => kept.flush()),
    );
  }
  return run;
}
