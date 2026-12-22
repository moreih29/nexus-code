import * as fs from "node:fs";
import * as path from "node:path";
import { counted, type MemoryNote } from "./run-log";

export const RESOURCE_FILE_MAX_BYTES = 4 * 1024 * 1024;
export const SUMMARY_EVERY = 10;
export const LOW_MEMORY_SHARE = 0.05;
export const WARN_FROM_MB = { tree: 2048, agent: 1024, main: 1536, app: 4096 } as const;
const TOP_TREES = 3;
export const PROGRAMS_FROM_MB = 1024;

export interface ProgramNote {
  readonly name: string;
  readonly under?: string;
  readonly count: number;
  readonly mb: number;
  readonly oldestMin: number;
}

export interface TreeNote {
  readonly kind: string;
  readonly name?: string;
  readonly workspaceId?: string;
  readonly tabId?: string;
  readonly pid: number;
  readonly mb: number;
  readonly processes: number;
  readonly programs?: readonly ProgramNote[];
  readonly quietMin?: number;
}

export interface AgentNote {
  readonly workspaceId: string;
  readonly where: "local" | "ssh";
  readonly pid: number;
  readonly mb: number;
  readonly heapMb: number;
  readonly goroutines: number;
  readonly trees: readonly TreeNote[];
}

export interface ResourceSample {
  readonly at: number;
  readonly mainMb: number;
  readonly appMb: number;
  readonly appByType: Readonly<Record<string, { count: number; mb: number }>>;
  readonly freeMb: number;
  readonly totalMb: number;
  readonly agents: readonly AgentNote[];
}

const shortId = (id: string | undefined): string => (id ?? "").slice(0, 8);

function treeKind(tree: TreeNote): string {
  return tree.name ? `${tree.kind} ${tree.name}` : tree.kind;
}

export function treeLabel(tree: TreeNote): string {
  const what = treeKind(tree);
  return tree.tabId ? `${what} ${shortId(tree.tabId)}` : what;
}

function programsText(tree: TreeNote): string {
  if (!tree.programs?.length) return "";
  const programs = tree.programs.map(
    ({ name, under, count, mb, oldestMin }) =>
      `${name}${under ? ` under ${under}` : ""} x${count} ${mb} MB oldest ${oldestMin}m`,
  );
  const quiet = tree.quietMin === undefined ? "" : `, last output ${tree.quietMin}m ago`;
  return `${quiet}: ${programs.join(", ")}`;
}

function localTrees(sample: ResourceSample): TreeNote[] {
  return sample.agents
    .filter((agent) => agent.where === "local")
    .flatMap((agent) => agent.trees)
    .sort((a, b) => b.mb - a.mb);
}

export function sampleLine(sample: ResourceSample): string {
  return JSON.stringify({
    ts: new Date(sample.at).toISOString(),
    mainMb: sample.mainMb,
    appMb: sample.appMb,
    appByType: sample.appByType,
    freeMb: sample.freeMb,
    totalMb: sample.totalMb,
    agents: sample.agents.map((agent) => ({
      workspace: shortId(agent.workspaceId),
      where: agent.where,
      pid: agent.pid,
      mb: agent.mb,
      heapMb: agent.heapMb,
      goroutines: agent.goroutines,
      trees: agent.trees.map((tree) => ({
        kind: tree.kind,
        ...(tree.name ? { name: tree.name } : {}),
        ...(tree.tabId ? { tab: shortId(tree.tabId) } : {}),
        pid: tree.pid,
        mb: tree.mb,
        processes: tree.processes,
        ...(tree.programs && tree.mb >= PROGRAMS_FROM_MB ? { programs: tree.programs } : {}),
        ...(tree.quietMin === undefined ? {} : { quietMin: tree.quietMin }),
      })),
    })),
  });
}

export function memoryNote(sample: ResourceSample): MemoryNote {
  const trees = localTrees(sample);
  return {
    mainMb: sample.mainMb,
    appMb: sample.appMb,
    freeMb: sample.freeMb,
    totalMb: sample.totalMb,
    trees: {
      count: trees.length,
      mb: trees.reduce((sum, tree) => sum + tree.mb, 0),
      top: trees.slice(0, TOP_TREES).map((tree) => `${treeLabel(tree)} ${tree.mb} MB`),
    },
  };
}

export function summaryLine(sample: ResourceSample): string {
  const note = memoryNote(sample);
  const local = sample.agents.filter((agent) => agent.where === "local");
  const agentMb = local.reduce((sum, agent) => sum + agent.mb, 0);
  const top = note.trees?.top.length ? ` (largest: ${note.trees.top.join(", ")})` : "";
  return (
    `resources: main ${sample.mainMb} MB, app processes ${sample.appMb} MB, ` +
    `${counted(local.length, "workspace agent")} ${agentMb} MB, ` +
    `${counted(note.trees?.count ?? 0, "process tree")} under them ${note.trees?.mb ?? 0} MB${top}, ` +
    `system ${sample.freeMb} of ${sample.totalMb} MB free`
  );
}

function step(mb: number, from: number): number {
  return mb < from ? -1 : Math.floor(Math.log2(mb / from));
}

export class ResourceWatch {
  private readonly warned = new Map<string, number>();
  private readonly lastTree = new Map<string, number>();
  private low = false;
  private samples = 0;

  note(sample: ResourceSample): {
    warnings: string[];
    reports: string[];
    summary: string | null;
  } {
    const warnings: string[] = [];
    const reports: string[] = [];
    const seen = new Set<string>();
    const check = (
      key: string,
      mb: number,
      from: number,
      text: () => string,
      report: () => string = text,
    ) => {
      seen.add(key);
      const at = step(mb, from);
      const before = this.warned.get(key) ?? -1;
      if (at > before) {
        warnings.push(text());
        reports.push(report());
      }
      if (at >= 0) this.warned.set(key, Math.max(at, before));
    };
    check("main", sample.mainMb, WARN_FROM_MB.main, () => {
      return `the main process holds ${sample.mainMb} MB`;
    });
    check("app", sample.appMb, WARN_FROM_MB.app, () => {
      return `the app's own processes hold ${sample.appMb} MB`;
    });
    this.lastTree.clear();
    for (const agent of sample.agents) {
      const workspace = shortId(agent.workspaceId);
      check(
        `agent:${agent.workspaceId}:${agent.pid}`,
        agent.mb,
        WARN_FROM_MB.agent,
        () => {
          return (
            `a workspace agent holds ${agent.mb} MB ` +
            `(workspace=${workspace}, where=${agent.where}, pid=${agent.pid}, goroutines=${agent.goroutines})`
          );
        },
        () => `a workspace agent holds ${agent.mb} MB (goroutines=${agent.goroutines})`,
      );
      for (const tree of agent.trees) {
        if (tree.tabId) this.lastTree.set(`${agent.workspaceId}:${tree.tabId}`, tree.mb);
        check(
          `tree:${agent.workspaceId}:${tree.pid}`,
          tree.mb,
          WARN_FROM_MB.tree,
          () => {
            return (
              `${treeLabel(tree)} holds ${tree.mb} MB in ${tree.processes} processes ` +
              `(workspace=${workspace}, where=${agent.where}, pid=${tree.pid})${programsText(tree)}`
            );
          },
          () =>
            `${treeKind(tree)} holds ${tree.mb} MB in ${tree.processes} processes${programsText(tree)}`,
        );
      }
    }
    for (const key of [...this.warned.keys()]) if (!seen.has(key)) this.warned.delete(key);
    const low = sample.totalMb > 0 && sample.freeMb < sample.totalMb * LOW_MEMORY_SHARE;
    if (low && !this.low) {
      const line = `the system is low on memory: ${sample.freeMb} of ${sample.totalMb} MB free`;
      warnings.push(line);
      reports.push(line);
    }
    if (low || sample.freeMb >= sample.totalMb * LOW_MEMORY_SHARE * 2) this.low = low;
    const summary = this.samples++ % SUMMARY_EVERY === 1 ? summaryLine(sample) : null;
    return { warnings, reports, summary };
  }

  lastTreeMb(workspaceId: string, tabId: string): number | undefined {
    return this.lastTree.get(`${workspaceId}:${tabId}`);
  }
}

export const resourceWatch = new ResourceWatch();

export interface LineFile {
  size(file: string): number;
  append(file: string, text: string): void;
  rename(from: string, to: string): void;
}

export const realLineFile: LineFile = {
  size(file) {
    try {
      return fs.statSync(file).size;
    } catch {
      return 0;
    }
  },
  append(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, text);
  },
  rename(from, to) {
    fs.renameSync(from, to);
  },
};

export function appendResourceLine(
  file: string,
  line: string,
  lines: LineFile = realLineFile,
  maxBytes: number = RESOURCE_FILE_MAX_BYTES,
): void {
  try {
    if (lines.size(file) + line.length + 1 > maxBytes) {
      lines.rename(file, file.replace(/\.log$/, ".old.log"));
    }
    lines.append(file, `${line}\n`);
  } catch {}
}

const lastOutputs = new Map<string, number>();

export function noteChatOutput(workspaceId: string, tabId: string, at = Date.now()): void {
  lastOutputs.set(`${workspaceId}:${tabId}`, at);
}

export function forgetChatOutput(workspaceId: string, tabId: string): void {
  lastOutputs.delete(`${workspaceId}:${tabId}`);
}

export function quietMinutes(
  workspaceId: string,
  tabId: string | undefined,
  now = Date.now(),
): number | undefined {
  const at = lastOutputs.get(`${workspaceId}:${tabId}`);
  return at === undefined ? undefined : Math.max(0, Math.round((now - at) / 60_000));
}
