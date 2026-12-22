import { describe, expect, test } from "bun:test";
import type { ChatPanel, ChatUpdate } from "../../../../../packages/remote-protocol/src";
import type { CliServices } from "../../../../../src/main/features/cli/context";
import { ChatWatches } from "../../../../../src/main/features/remote/chat-watches";
import { fitsAsResult } from "../../../../../src/main/features/remote/serving/common";
import {
  fitPanel,
  MAX_PANEL_BYTES,
} from "../../../../../src/main/features/remote/serving/fit-panel";

const task = (id: number, status: string, chars = 5_000): ChatPanel["tasks"][number] => ({
  taskId: `b${id}`,
  type: "local_bash",
  description: "가".repeat(chars / 3),
  status,
});

const panelOf = (over: Partial<ChatPanel>): ChatPanel => ({
  todos: [],
  tasks: [],
  agents: [],
  changedFiles: [],
  context: null,
  goal: null,
  ...over,
});

const sizeOf = (panel: ChatPanel) => Buffer.byteLength(JSON.stringify(panel), "utf8");

const manyTasks = () => [
  task(0, "running"),
  ...Array.from({ length: 300 }, (_, i) => task(i + 1, "completed")),
];

describe("a side panel too large to send", () => {
  test("one that fits is sent as it is", () => {
    const panel = panelOf({ tasks: [task(1, "completed")] });
    expect(fitPanel(panel)).toBe(panel);
  });

  test("loses its oldest finished tasks first, and keeps the running ones", () => {
    const { tasks } = fitPanel(panelOf({ tasks: manyTasks() }), MAX_PANEL_BYTES);
    expect(tasks[0]?.taskId).toBe("b0");
    expect(tasks.at(-1)?.taskId).toBe("b300");
    expect(tasks.length).toBeLessThan(301);
    expect(sizeOf(panelOf({ tasks }))).toBeLessThanOrEqual(MAX_PANEL_BYTES);
  });

  test("ends even when every task is running, or nothing can be left out", () => {
    const running = Array.from({ length: 300 }, (_, i) => task(i, "running"));
    expect(sizeOf(fitPanel(panelOf({ tasks: running }), MAX_PANEL_BYTES))).toBeLessThanOrEqual(
      MAX_PANEL_BYTES,
    );
    expect(fitPanel(panelOf({}), 1)).toEqual(panelOf({}));
  });

  test("cuts the changed files when they are the larger part", () => {
    const changedFiles = Array.from({ length: 20_000 }, (_, i) => ({ path: `/src/${i}/a.ts` }));
    const fitted = fitPanel(panelOf({ tasks: [task(1, "completed")], changedFiles }), 100_000);
    expect(fitted.tasks).toHaveLength(1);
    expect(fitted.changedFiles[0]?.path).toBe("/src/0/a.ts");
    expect(sizeOf(fitted)).toBeLessThanOrEqual(100_000);
  });

  test("a chat with that panel still opens, with all its messages, and still updates", async () => {
    const panel = panelOf({ tasks: manyTasks() });
    const asked: string[] = [];
    const sent: ChatUpdate[] = [];
    const services = {
      listWorkspaces: () => [{ id: "w1", name: "app", rootPath: "/src/app" }],
      ui: async (op: string) => {
        if (op === "tabs.list") return { tabs: [{ id: "t1", type: "claude", title: "Chat" }] };
        asked.push(op);
        return {
          start: 0,
          total: 30,
          items: Array.from({ length: 30 }, (_, i) => ({ kind: "shell", key: `k${i}` })),
          tools: {},
          tasks: {},
          agentItems: {},
          panel,
        };
      },
    } as unknown as CliServices;
    const watches = new ChatWatches({
      services: () => services,
      notify: async (_to, update) => {
        sent.push(update);
        return true;
      },
    });
    const page = await watches.watch("d1", { workspaceId: "w1", tabId: "t1", limit: 30 });
    expect(asked).toEqual(["chat.watch"]);
    expect(page.items).toHaveLength(30);
    expect(fitsAsResult(page)).toBe(true);
    await watches.changed(page.watchId, {
      total: 30,
      items: [],
      tools: {},
      tasks: {},
      agentItems: {},
      panel,
    });
    expect(sent.map((update) => update.rev)).toEqual([1]);
    expect(sent[0]?.panel?.tasks[0]?.taskId).toBe("b0");
  });
});
