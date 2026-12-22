import { describe, expect, test } from "bun:test";
import { RpcErrorCode } from "../../../../../packages/remote-protocol/src";
import type { CliServices } from "../../../../../src/main/features/cli/context";
import { MAX_MESSAGE_BYTES } from "../../../../../src/main/features/remote/room";
import { chatWork, chatWorkItem } from "../../../../../src/main/features/remote/serving/chat-work";
import { fitsAsResult } from "../../../../../src/main/features/remote/serving/common";

const chat = { workspaceId: "w1", tabId: "t1" };

function servicesWith(answer: (op: string, args: Record<string, unknown>) => unknown) {
  return {
    listWorkspaces: () => [{ id: "w1", name: "app", rootPath: "/src/app" }],
    ui: async (op: string, args: Record<string, unknown>) =>
      op === "tabs.list"
        ? { tabs: [{ id: "t1", type: "claude", title: "Chat" }] }
        : answer(op, args),
  } as unknown as CliServices;
}

const task = (chars: number) => ({
  taskId: "b1",
  type: "local_bash",
  description: "가".repeat(chars),
  status: "completed",
});

describe("a chat's work for another device", () => {
  test("a page too large comes with fewer rows", async () => {
    const limits: unknown[] = [];
    const services = servicesWith((_op, { limit }) => {
      limits.push(limit);
      const tasks = Array.from({ length: Number(limit) }, () => task(20_000));
      return { start: 0, total: 99, tasks, agents: [] };
    });
    const page = await chatWork(services, { ...chat, kind: "tasks", limit: 40 });
    expect(limits).toEqual([40, 20, 10]);
    expect(page.tasks).toHaveLength(10);
  });

  test("an item too large for a message is cut, and says so", async () => {
    const services = servicesWith(() => ({ task: task(MAX_MESSAGE_BYTES) }));
    const item = await chatWorkItem(services, { ...chat, kind: "tasks", id: "b1" });
    expect(item.truncated).toBe(true);
    expect(fitsAsResult(item)).toBe(true);
    const small = servicesWith(() => ({ task: task(10) }));
    expect(await chatWorkItem(small, { ...chat, kind: "tasks", id: "b1" })).toEqual({
      task: task(10),
    });
  });

  test("an unknown item or tab is not found", async () => {
    const services = servicesWith(() => null);
    await expect(
      chatWorkItem(services, { ...chat, kind: "agents", id: "x" }),
    ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
    await expect(
      chatWork(services, { workspaceId: "w1", tabId: "other", kind: "tasks" }),
    ).rejects.toMatchObject({ code: RpcErrorCode.NotFound });
  });
});
