import i18next from "i18next";
import type { ChatCommand } from "../../../../packages/remote-protocol/src";
import type { RelaySender } from "../../../shared/chat/relay";
import { toolSummary } from "../../components/chat/tool-row";
import { type ToastInput, watchToasts } from "../../components/ui/toast";
import { useTabsStore } from "../../state/stores/tabs";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import type { AgentTabController } from "../chat/agent-tab";
import {
  APP_COMMANDS,
  appCommandsBeside,
  commandNamed,
  listedCommands,
} from "../chat/app-commands";
import { runAppCommand } from "../chat/claude/run-command";
import { collaborationModeOf } from "../chat/codex/collaboration";
import { CODEX_COMMANDS, CODEX_REMOTE_COMMANDS } from "../chat/codex/commands";
import { runCodexCommand } from "../chat/codex/run-command";
import { FAILURE } from "../chat/failure-text";
import type { ChatModel, ToolCall } from "../chat/model";
import { relayedOf, withRelayed } from "../chat/relayed";
import { type CommandCard, chatKey, useChatStore } from "../chat/store";
import { UiRequestError } from "../cli/handler";

export const CLAUDE_REMOTE_COMMANDS: ReadonlySet<string> = new Set([
  "btw",
  "plan",
  "add-dir",
  "sandbox",
  "fork",
  "branch",
  "subtask",
  "background",
  "export",
  "memory",
  "permissions",
  "hooks",
  "skills",
  "tasks",
  "workflows",
  "plugin",
  "remote-control",
]);

const SETTINGS: Readonly<Record<string, "model" | "effort">> = { model: "model", effort: "effort" };

const t = (key: string) => i18next.t(key);

export function chatCommandsOf(
  agent: "claude" | "codex",
  model: ChatModel,
  collaboration = false,
): ChatCommand[] {
  if (agent === "codex") {
    return CODEX_COMMANDS.filter(
      (c) =>
        (CODEX_REMOTE_COMMANDS.has(c.name) || SETTINGS[c.name]) &&
        (collaboration || !collaborationModeOf(c.name)),
    ).map((c) => ({
      name: c.name,
      description: t(`chat.codex.commands.describe.${c.name}`),
      ...(SETTINGS[c.name]
        ? { runs: "settings" as const, sets: SETTINGS[c.name] }
        : { runs: "command" as const }),
      ...(c.argumentHint ? { args: c.argumentHint } : {}),
      ...(c.aliases?.length ? { aliases: [...c.aliases] } : {}),
    }));
  }
  const cli = listedCommands(model.init?.commands ?? model.slashCommands ?? []);
  const own: ChatCommand[] = [
    ...cli.filter((c) => c.builtin),
    ...cli.filter((c) => !c.builtin),
  ].map((c) => ({
    name: c.name,
    description: c.description ?? "",
    ...(SETTINGS[c.name]
      ? { runs: "settings" as const, sets: SETTINGS[c.name] }
      : { runs: "send" as const }),
    ...(c.argumentHint ? { args: c.argumentHint } : {}),
  }));
  const app: ChatCommand[] = appCommandsBeside(cli, (name) => t(`chat.commands.describe.${name}`))
    .filter((c) => CLAUDE_REMOTE_COMMANDS.has(c.name))
    .map((c) => ({
      name: c.name,
      description: c.description ?? "",
      runs: "command" as const,
      ...(c.argumentHint ? { args: c.argumentHint } : {}),
      ...(c.aliases?.length ? { aliases: [...c.aliases] } : {}),
    }));
  const builtin = own.length - cli.filter((c) => !c.builtin).length;
  return [...own.slice(0, builtin), ...app, ...own.slice(builtin)];
}

function remoteCommandNamed(agent: "claude" | "codex", typed: string): string | null {
  const lower = typed.replace(/^\//, "").toLowerCase();
  const table = agent === "claude" ? APP_COMMANDS : CODEX_COMMANDS;
  const allowed = agent === "claude" ? CLAUDE_REMOTE_COMMANDS : CODEX_REMOTE_COMMANDS;
  const found = commandNamed(table, lower);
  return found && allowed.has(found.name) ? found.name : null;
}

export async function runRemoteCommand(
  workspaceId: string,
  tabId: string,
  target: AgentTabController,
  typed: string,
  args: string,
  from?: RelaySender,
): Promise<{ message?: string; card?: boolean; tabId?: string }> {
  const name = remoteCommandNamed(target.agent, typed);
  if (!name) {
    throw new UiRequestError(
      `/${typed} is not one of the app's commands another device can run; chat.commands lists them`,
    );
  }
  const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
  if (tab?.type !== "claude" && tab?.type !== "codex") throw new UiRequestError(FAILURE.tabGone);
  const props = tab.props;
  const rootPath =
    useWorkspacesStore.getState().workspaces.find((w) => w.id === workspaceId)?.rootPath ??
    props.cwd;
  const key = chatKey(workspaceId, tabId);
  const chat = useChatStore.getState().tabs[key];
  if (!chat) throw new UiRequestError(FAILURE.tabGone);
  const { history, model } = chat;
  const items = withRelayed(
    history ? [...history.items, ...model.items] : model.items,
    relayedOf(props),
  );
  const tools = history ? { ...history.tools, ...model.tools } : model.tools;
  const before = new Set(Object.keys(useTabsStore.getState().byWorkspace[workspaceId] ?? {}));
  const cardBefore = chat.card?.id;
  const said: ToastInput[] = [];
  const stopWatching = watchToasts((toast) => said.push(toast));
  try {
    const shared = {
      workspaceId,
      tabId,
      cwd: props.cwd,
      rootPath,
      items,
      tools,
      summarize: (tool: ToolCall) => toolSummary(tool, props.cwd),
      openFileTab: () => {},
      ...(from ? { from } : {}),
    };
    if (target.agent === "claude") {
      await runAppCommand(
        { name, args },
        { ...shared, controller: target.controller, openUrl: () => {} },
      );
    } else {
      await runCodexCommand(
        { name, args },
        {
          ...shared,
          controller: target.controller,
          ...(props.profileId ? { profileId: props.profileId } : {}),
        },
      );
    }
  } finally {
    stopWatching();
  }
  const problem = said.find((toast) => toast.kind !== "info");
  if (problem) throw new UiRequestError(problem.message);
  const card = useChatStore.getState().tabs[key]?.card;
  const fromCard = card && card.id !== cardBefore ? cardText(card) : undefined;
  const message = fromCard ?? said.at(-1)?.message;
  const opened = Object.keys(useTabsStore.getState().byWorkspace[workspaceId] ?? {}).find(
    (id) => !before.has(id),
  );
  return {
    ...(message ? { message, card: fromCard !== undefined } : {}),
    ...(opened ? { tabId: opened } : {}),
  };
}

const labelOf = (text: string) => text.replace(/[[\]]/g, "\\$&");

export function cardText(card: CommandCard): string | undefined {
  if (card.error) return card.error;
  const parts: string[] = [];
  if (card.text) parts.push(card.text);
  if (card.files?.length) {
    parts.push(card.files.map((file) => `- [${labelOf(file.label)}](<${file.path}>)`).join("\n"));
  }
  for (const section of card.sections ?? []) {
    const rows = section.rows.map((row) => `- ${row.label}${row.detail ? ` — ${row.detail}` : ""}`);
    parts.push(`**${section.title}**\n\n${rows.length > 0 ? rows.join("\n") : section.empty}`);
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}
