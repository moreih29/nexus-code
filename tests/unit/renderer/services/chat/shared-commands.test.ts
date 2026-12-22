import { describe, expect, test } from "bun:test";
import { APP_COMMANDS } from "../../../../../src/renderer/services/chat/app-commands";
import { claudeHooksOf } from "../../../../../src/renderer/services/chat/claude/command-data";
import {
  CODEX_COMMANDS,
  codexHooksOf,
} from "../../../../../src/renderer/services/chat/codex/commands";
import {
  type CommandAgent,
  runSharedCommand,
  SHARED_COMMANDS,
  showInCard,
} from "../../../../../src/renderer/services/chat/shared-commands";
import type { CommandCard } from "../../../../../src/renderer/services/chat/store";

const DIFFER: Readonly<Record<string, string>> = {
  plan: "Claude has a permission mode and a plan file, Codex a collaboration mode",
  status: "opens a part of the side panel, before a command runs",
  resume: "opens the list of conversations in the tab, before a command runs",
  logout: "Claude signs out in a terminal, Codex by a request",
};

function holder() {
  let card: Partial<CommandCard> = {};
  return {
    card: () => card,
    showCard: (shown: Omit<CommandCard, "id">) => {
      card = { ...shown };
      return "1";
    },
    updateCard: (_id: string, patch: Partial<CommandCard>) => {
      card = { ...card, ...patch };
    },
  };
}

function agent(over: Partial<CommandAgent>): CommandAgent {
  return {
    name: "Claude",
    helpIntro: "",
    commands: async () => [],
    conversation: async () => ({ items: [], tools: {} }),
    skills: async () => [],
    hooks: async () => ({ hooks: [], problems: [] }),
    fork: () => null,
    ...over,
  };
}

async function run(name: string, over: Partial<CommandAgent>) {
  const controller = holder();
  const ran = await runSharedCommand(
    { name, args: "" },
    {
      controller,
      workspaceId: "w",
      tabId: "t",
      cwd: "/w",
      rootPath: "/w",
      items: [],
      tools: {},
      summarize: () => "",
      openFileTab: () => {},
    },
    agent(over),
  );
  return { ran, card: controller.card() };
}

describe("a command both agents have", () => {
  test("runs the same code, or says why it cannot", () => {
    const codex = new Set(CODEX_COMMANDS.map((c) => c.name));
    const both = APP_COMMANDS.map((c) => c.name).filter((name) => codex.has(name));
    const accounted = [...SHARED_COMMANDS, ...Object.keys(DIFFER)];
    expect(both.sort()).toEqual(accounted.sort());
  });

  test("shows hooks by event, whichever agent listed them", async () => {
    const claude = claudeHooksOf({
      events: [{ name: "Stop", summary: "When a turn ends" }],
      hooks: [
        { event: "Stop", type: "command", displayText: "./check.sh", sourceLabel: "User" },
        { event: "PreToolUse", matcher: "Bash", type: "command", displayText: "./a.sh" },
      ],
    });
    const { card } = await run("hooks", { hooks: async () => claude });
    expect(card.sections?.map((s) => [s.title, s.rows.map((r) => r.label)])).toEqual([
      ["Stop — When a turn ends", ["command · ./check.sh"]],
      ["PreToolUse", ["Bash · command · ./a.sh"]],
    ]);
    const codex = codexHooksOf({
      data: [{ hooks: [{ key: "k", eventName: "Stop", command: "./b.sh", source: "user" }] }],
    });
    const shown = await run("hooks", { hooks: async () => codex });
    expect(shown.card.sections?.[0]).toMatchObject({
      title: "Stop",
      rows: [{ label: "./b.sh", detail: "user" }],
    });
  });

  test("leaves the agent's own commands to it", async () => {
    expect((await run("goal", {})).ran).toBe(false);
  });
});

test("a card tells what went wrong instead of loading on", async () => {
  const card = holder();
  await showInCard(card, "/skills", () => Promise.reject(new Error("down")));
  expect(card.card()).toEqual({ title: "/skills", loading: false, error: "down" });
});
