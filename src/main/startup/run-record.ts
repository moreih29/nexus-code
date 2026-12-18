import * as os from "node:os";
import * as path from "node:path";
import { app, powerMonitor } from "electron";
import type { Logger } from "../../shared/log/types";
import { machineHost } from "../features/system-stats/local";
import { vmStatUsed } from "../features/system-stats/parse";
import { noteCrashDumps } from "../infra/crash-dumps";
import { watchRunEnd, watchSessionEnd } from "../infra/run-end";
import { beginRun, type Run } from "../infra/run-log";

const MB = 1_048_576;

async function freeMemory(): Promise<number> {
  const vmStat = await machineHost.vmStat();
  const used = vmStat === null ? null : vmStatUsed(vmStat);
  return used === null ? os.freemem() : Math.max(os.totalmem() - used, 0);
}

export function startRunRecord(userData: string, logger: Logger): Run {
  const run = beginRun(path.join(userData, "running.json"), app.getVersion(), logger);
  noteCrashDumps(app.getPath("crashDumps"), run.cutShortSince, logger);
  watchRunEnd({
    run,
    logger,
    quit: () => app.quit(),
    memory: async () => ({
      mainMb: Math.round(process.memoryUsage.rss() / MB),
      appMb: Math.round(
        app.getAppMetrics().reduce((sum, metric) => sum + metric.memory.workingSetSize, 0) / 1024,
      ),
      freeMb: Math.round((await freeMemory()) / MB),
      totalMb: Math.round(os.totalmem() / MB),
    }),
    platform: process.platform,
    signals: process,
    power: powerMonitor,
  });
  if (process.platform === "win32") {
    app.on("browser-window-created", (_event, win) => watchSessionEnd(win, run, logger));
  }
  return run;
}
