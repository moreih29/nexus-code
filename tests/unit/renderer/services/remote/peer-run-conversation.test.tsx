import { expect, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import type { ChatPage } from "../../../../../packages/remote-protocol/src";
import * as ipc from "../../../../../src/renderer/ipc/client";
import {
  type PeerRunConversation,
  usePeerRunConversation,
} from "../../../../../src/renderer/services/remote/peer-runs";
import type { AgentRun } from "../../../../../src/shared/claude/activity";
import { ipcOk } from "../../../../../src/shared/ipc/result";
import { withTestDom } from "../../../../helpers/test-dom";

const pageOf = (runId: string, start: number, count: number): ChatPage => ({
  status: {
    agent: "claude",
    title: "Run",
    running: false,
    process: "none",
    turn: null,
    streaming: null,
    permissions: [],
  },
  total: start + count,
  start,
  items: Array.from({ length: count }, (_, i) => ({
    kind: "notice",
    key: `${runId}-${start + i}`,
    code: "info",
    text: `${runId} ${start + i}`,
  })) as unknown as ChatPage["items"],
  tools: {},
  tasks: {},
  agentItems: {},
});

const run = (id: string): AgentRun =>
  ({
    id,
    kind: "print",
    start: 0,
    end: 1,
    state: "done",
    tools: [],
    toolCount: 0,
    failedCount: 0,
  }) as unknown as AgentRun;

test("earlier items asked for one run are not put into the run shown after it", async () => {
  let earlier: ((value: unknown) => void) | undefined;
  const call = spyOn(ipc, "ipcCallResult").mockImplementation(((
    _channel: string,
    _method: string,
    args: { runId: string; before?: number },
  ) =>
    args.before !== undefined
      ? new Promise((resolve) => {
          earlier = resolve;
        })
      : Promise.resolve(ipcOk(pageOf(args.runId, 2, 1)))) as never);
  let shown: PeerRunConversation | null = null;
  const ref = { deviceId: "d1", workspaceId: "w1", tabId: "t1" };
  const runs = { r1: run("r1"), r2: run("r2") };
  function Probe({ runId }: { runId: "r1" | "r2" }) {
    shown = usePeerRunConversation(ref, runs[runId], true);
    return null;
  }
  try {
    await withTestDom(async (_host, root) => {
      await act(async () => root.render(createElement(Probe, { runId: "r1" })));
      await act(async () => shown?.older?.load());
      await act(async () => root.render(createElement(Probe, { runId: "r2" })));
      await act(async () => earlier?.(ipcOk(pageOf("r1", 0, 2))));
      expect(shown?.older?.count).toBe(2);
      expect(shown?.model.items.map((item) => item.key)).toEqual(["r2-2"]);
    });
  } finally {
    call.mockRestore();
  }
});
