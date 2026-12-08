import { describe, expect, test } from "bun:test";
import { watchToasts } from "../../../../../../src/renderer/components/ui/toast";
import type { AppCommandContext } from "../../../../../../src/renderer/services/chat/claude/run-command";
import { showTasks } from "../../../../../../src/renderer/services/chat/claude/run-command-cards";
import type { CardSection } from "../../../../../../src/renderer/services/chat/store";

const agents = JSON.stringify([
  { kind: "background", id: "bg1", name: "build", status: "running" },
]);

describe("stopping a background session from /tasks", () => {
  test("says so when claude could not stop it", async () => {
    const shown: string[] = [];
    const stopWatching = watchToasts((toast) => shown.push(toast.message));
    let sections: CardSection[] = [];
    const previous = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      ipc: {
        listen: () => () => {},
        cancel: () => {},
        call: (_channel: string, _method: string, args: { command: { kind: string } }) =>
          Promise.resolve(
            args.command.kind === "agents"
              ? { code: 0, stdout: agents, stderr: "" }
              : { code: 1, stdout: "", stderr: "no such session" },
          ),
      },
    };
    try {
      const ctx = {
        workspaceId: "w1",
        cwd: "/work",
        controller: {
          profileId: undefined,
          state: { model: { tasks: {} } },
          showCard: () => "card",
          updateCard: (_id: string, card: { sections?: CardSection[] }) => {
            if (card.sections) sections = card.sections;
          },
        },
      } as unknown as AppCommandContext;
      await showTasks(ctx, "/tasks", false);
      const stop = sections[1]?.rows[0]?.actions[1];
      expect(stop).toBeDefined();
      stop?.run();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(shown).toContain("no such session");
    } finally {
      stopWatching();
      (globalThis as { window?: unknown }).window = previous;
    }
  });
});
