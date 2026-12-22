import { describe, expect, test } from "bun:test";
import {
  appendResourceLine,
  forgetChatOutput,
  type LineFile,
  memoryNote,
  noteChatOutput,
  quietMinutes,
  type ResourceSample,
  ResourceWatch,
  SUMMARY_EVERY,
  sampleLine,
  summaryLine,
} from "../../../src/main/infra/resource-log";

function sample(over: Partial<ResourceSample> = {}): ResourceSample {
  return {
    at: 0,
    mainMb: 300,
    appMb: 1200,
    appByType: { Tab: { count: 2, mb: 800 } },
    freeMb: 16000,
    totalMb: 32000,
    agents: [
      {
        workspaceId: "8dd9f4b1-c920-466d",
        where: "local",
        pid: 10,
        mb: 40,
        heapMb: 12,
        goroutines: 55,
        trees: [
          {
            kind: "chat",
            name: "claude",
            workspaceId: "8dd9f4b1-c920-466d",
            tabId: "a30623ec-5651-4929",
            pid: 11,
            mb: 900,
            processes: 4,
          },
          { kind: "terminal", tabId: "402952ec-32cb", pid: 12, mb: 120, processes: 2 },
        ],
      },
      {
        workspaceId: "ffff0000-1111",
        where: "ssh",
        pid: 20,
        mb: 30,
        heapMb: 8,
        goroutines: 20,
        trees: [
          { kind: "chat", name: "codex", tabId: "bbbbbbbb-2222", pid: 21, mb: 5000, processes: 1 },
        ],
      },
    ],
    ...over,
  };
}

describe("resource log", () => {
  test("a line holds every process tree with shortened ids", () => {
    const line = JSON.parse(sampleLine(sample()));
    expect(line.ts).toBe("1970-01-01T00:00:00.000Z");
    expect(line.agents[0].workspace).toBe("8dd9f4b1");
    expect(line.agents[0].trees[0]).toEqual({
      kind: "chat",
      name: "claude",
      tab: "a30623ec",
      pid: 11,
      mb: 900,
      processes: 4,
    });
    expect(line.appByType.Tab).toEqual({ count: 2, mb: 800 });
  });

  test("the marker note and the summary count this computer's trees only", () => {
    expect(memoryNote(sample()).trees).toEqual({
      count: 2,
      mb: 1020,
      top: ["chat claude a30623ec 900 MB", "terminal 402952ec 120 MB"],
    });
    expect(summaryLine(sample())).toBe(
      "resources: main 300 MB, app processes 1200 MB, 1 workspace agent 40 MB, " +
        "2 process trees under them 1020 MB (largest: chat claude a30623ec 900 MB, " +
        "terminal 402952ec 120 MB), system 16000 of 32000 MB free",
    );
  });

  test("minutes since a chat's last output, until it ends", () => {
    expect(quietMinutes("w", "t", 0)).toBeUndefined();
    noteChatOutput("w", "t", 60_000);
    expect(quietMinutes("w", "t", 360_000)).toBe(5);
    forgetChatOutput("w", "t");
    expect(quietMinutes("w", "t", 360_000)).toBeUndefined();
  });

  test("a large tree names its programs in the warning and the line, a small one does not", () => {
    const withTree = (mb: number) =>
      sample({
        agents: [
          {
            ...sample().agents[0],
            trees: [
              {
                kind: "chat",
                name: "codex",
                pid: 11,
                mb,
                processes: 13,
                quietMin: 42,
                programs: [
                  { name: "node", under: "zsh", count: 12, mb: 1800, oldestMin: 180 },
                  { name: "codex", count: 1, mb: 300, oldestMin: 200 },
                ],
              },
            ],
          },
        ],
      });
    expect(new ResourceWatch().note(withTree(2100)).reports).toEqual([
      "chat codex holds 2100 MB in 13 processes, last output 42m ago: " +
        "node under zsh x12 1800 MB oldest 180m, codex x1 300 MB oldest 200m",
    ]);
    expect(new ResourceWatch().note(withTree(2100)).warnings).toEqual([
      "chat codex holds 2100 MB in 13 processes (workspace=8dd9f4b1, where=local, pid=11), " +
        "last output 42m ago: node under zsh x12 1800 MB oldest 180m, codex x1 300 MB oldest 200m",
    ]);
    const programs = (mb: number) =>
      JSON.parse(sampleLine(withTree(mb))).agents[0].trees[0].programs;
    expect(programs(2100)).toHaveLength(2);
    expect(programs(900)).toBeUndefined();
  });

  test("a tree is warned about once per doubling, and again after it is gone and back", () => {
    const watch = new ResourceWatch();
    const withTree = (mb: number) =>
      sample({
        agents: [
          {
            ...sample().agents[0],
            trees: [
              { kind: "chat", name: "claude", tabId: "a30623ec-1", pid: 11, mb, processes: 3 },
            ],
          },
        ],
      });
    expect(watch.note(withTree(900)).warnings).toEqual([]);
    expect(watch.note(withTree(2100)).warnings).toEqual([
      "chat claude a30623ec holds 2100 MB in 3 processes (workspace=8dd9f4b1, where=local, pid=11)",
    ]);
    expect(watch.note(withTree(3000)).warnings).toEqual([]);
    expect(watch.note(withTree(1000)).warnings).toEqual([]);
    expect(watch.note(withTree(4200)).warnings).toHaveLength(1);
    expect(watch.lastTreeMb("8dd9f4b1-c920-466d", "a30623ec-1")).toBe(4200);
    expect(watch.note(sample({ agents: [] })).warnings).toEqual([]);
    expect(watch.lastTreeMb("8dd9f4b1-c920-466d", "a30623ec-1")).toBeUndefined();
    expect(watch.note(withTree(2100)).warnings).toHaveLength(1);
  });

  test("the main process, the app, an agent and low system memory are warned about", () => {
    const watch = new ResourceWatch();
    const heavy = sample({
      mainMb: 1600,
      appMb: 5000,
      freeMb: 1000,
      agents: [{ ...sample().agents[0], mb: 1100, trees: [] }],
    });
    const { warnings, reports } = watch.note(heavy);
    expect(reports[2]).toBe("a workspace agent holds 1100 MB (goroutines=55)");
    expect(warnings).toEqual([
      "the main process holds 1600 MB",
      "the app's own processes hold 5000 MB",
      "a workspace agent holds 1100 MB (workspace=8dd9f4b1, where=local, pid=10, goroutines=55)",
      "the system is low on memory: 1000 of 32000 MB free",
    ]);
    expect(watch.note(heavy).warnings).toEqual([]);
    expect(watch.note({ ...heavy, freeMb: 2000 }).warnings).toEqual([]);
    expect(watch.note({ ...heavy, freeMb: 1000 }).warnings).toEqual([]);
    expect(watch.note({ ...heavy, freeMb: 8000 }).warnings).toEqual([]);
    expect(watch.note({ ...heavy, freeMb: 1000 }).warnings).toEqual([
      "the system is low on memory: 1000 of 32000 MB free",
    ]);
  });

  test("a summary comes with the second sample, once the app is up, and every tenth after", () => {
    const watch = new ResourceWatch();
    const summaries = Array.from({ length: SUMMARY_EVERY + 2 }, () => watch.note(sample()).summary);
    expect(summaries.map((summary, index) => (summary ? index : -1)).filter((i) => i >= 0)).toEqual(
      [1, SUMMARY_EVERY + 1],
    );
  });

  test("the file is set aside when a line would take it past its size", () => {
    const sizes = new Map<string, number>([["r.log", 95]]);
    const moved: string[] = [];
    const lines: LineFile = {
      size: (file) => sizes.get(file) ?? 0,
      append: (file, text) => void sizes.set(file, (sizes.get(file) ?? 0) + text.length),
      rename: (from, to) => {
        moved.push(`${from}>${to}`);
        sizes.delete(from);
      },
    };
    appendResourceLine("r.log", "abc", lines, 100);
    expect(moved).toEqual([]);
    appendResourceLine("r.log", "abcdef", lines, 100);
    expect(moved).toEqual(["r.log>r.old.log"]);
    expect(sizes.get("r.log")).toBe(7);
  });
});
