import i18next from "i18next";
import type { RelaySender } from "../../../shared/chat/relay";
import { showToast } from "../../components/ui/toast";
import { showChanges } from "../agent-sessions/actions";
import { closeTabWithConfirm } from "../editor/save/close-tab";
import {
  type ConversationCommandContext,
  copyAnswer,
  exportConversation,
} from "./conversation-commands";
import type { ChatItem, CommandInfo, ToolCall } from "./model";
import { type CardSection, type CommandCard, chatKey, useChatStore } from "./store";

export interface TypedCommand {
  name: string;
  args: string;
}

export function titleOfCommand({ name, args }: TypedCommand): string {
  return `/${name}${args ? ` ${args}` : ""}`;
}

export interface CardHolder {
  showCard(card: Omit<CommandCard, "id">): string;
  updateCard(id: string, patch: Partial<Omit<CommandCard, "id">>): void;
}

export interface CommandContext<Controller> extends ConversationCommandContext {
  controller: Controller;
  tabId: string;
  from?: RelaySender;
}

export interface SkillRow {
  name: string;
  source: string;
  path?: string;
  enabled?: boolean;
}

export interface HookRow {
  key: string;
  event: string;
  about?: string;
  matcher?: string;
  handler: string;
  source: string;
  path?: string;
  enabled?: boolean;
  trust?: string;
}

export interface HookList {
  hooks: HookRow[];
  problems: string[];
}

export interface CommandAgent {
  name: string;
  helpIntro: string;
  commands(): Promise<CommandInfo[]>;
  conversation(): Promise<{
    items: readonly ChatItem[];
    tools: Readonly<Record<string, ToolCall>>;
  }>;
  skills(): Promise<SkillRow[]>;
  hooks(): Promise<HookList>;
  fork(): string | null;
}

type SharedContext = CommandContext<CardHolder>;

type SharedCommand = (
  ctx: SharedContext,
  agent: CommandAgent,
  command: TypedCommand,
) => void | Promise<void>;

const words = () => i18next.t.bind(i18next);

export async function showInCard(
  holder: CardHolder,
  title: string,
  load: () => Promise<Partial<Omit<CommandCard, "id">>>,
): Promise<void> {
  const id = holder.showCard({ title, loading: true });
  try {
    holder.updateCard(id, { loading: false, ...(await load()) });
  } catch (err) {
    holder.updateCard(id, { loading: false, error: (err as Error).message });
  }
}

function openAction(ctx: SharedContext, path: string | undefined) {
  if (!path) return [];
  return [{ label: words()("chat.commands.open"), run: () => ctx.openFileTab(path) }];
}

const told = (parts: readonly (string | undefined)[]) => parts.filter(Boolean).join(" · ");

function skillsSection(ctx: SharedContext, skills: readonly SkillRow[]): CardSection {
  const t = words();
  return {
    title: t("chat.commands.skills_title", { count: skills.length }),
    empty: t("chat.commands.skills_none"),
    rows: skills.map((skill) => ({
      id: `${skill.source}/${skill.path ?? skill.name}`,
      label: skill.name,
      detail: told([
        skill.source,
        skill.enabled === false ? t("chat.commands.plugin_off") : undefined,
      ]),
      actions: openAction(ctx, skill.path),
    })),
  };
}

const TRUST_WORDS: Readonly<Record<string, string>> = {
  untrusted: "chat.commands.hook_untrusted",
  modified: "chat.commands.hook_modified",
};

function hookSections(ctx: SharedContext, { hooks, problems }: HookList): CardSection[] {
  const t = words();
  const events = [...new Set(hooks.map((hook) => hook.event))];
  const sections = events.map((event): CardSection => {
    const own = hooks.filter((hook) => hook.event === event);
    const about = own.find((hook) => hook.about)?.about;
    return {
      title: about ? `${event} — ${about}` : event,
      empty: "",
      rows: own.map((hook) => ({
        id: hook.key,
        label: told([hook.matcher, hook.handler]),
        detail: told([
          hook.source,
          hook.enabled === false ? t("chat.commands.plugin_off") : undefined,
          hook.trust && TRUST_WORDS[hook.trust] ? t(TRUST_WORDS[hook.trust]) : undefined,
        ]),
        actions: openAction(ctx, hook.path),
      })),
    };
  });
  if (problems.length > 0) {
    sections.push({
      title: t("chat.commands.hooks_problems"),
      empty: "",
      rows: problems.map((label, index) => ({ id: String(index), label, actions: [] })),
    });
  }
  return sections;
}

export function commandLines(commands: readonly CommandInfo[]): string {
  return commands
    .map(
      ({ name, argumentHint, description }) =>
        `- \`/${name}${argumentHint ? ` ${argumentHint}` : ""}\` — ${description}`,
    )
    .join("\n");
}

const SHARED: Readonly<Record<string, SharedCommand>> = {
  copy: (ctx, _agent, { args }) => copyAnswer(ctx.items, args),
  diff: (ctx) => showChanges(ctx.workspaceId),
  exit: async (ctx) => {
    await closeTabWithConfirm(ctx.workspaceId, ctx.tabId, { askIfRunning: false });
  },
  export: async (ctx, agent, { args }) =>
    exportConversation({ ...ctx, ...(await agent.conversation()) }, args, agent.name),
  fork: (ctx, agent, { args }) => {
    const tabId = agent.fork();
    if (!tabId) {
      showToast({ kind: "warning", message: words()("chat.commands.fork_none") });
      return;
    }
    if (!args) return;
    const draft = { text: args, images: [], nonce: Date.now() };
    useChatStore.getState().update(chatKey(ctx.workspaceId, tabId), (prev) => ({ ...prev, draft }));
  },
  help: async (ctx, agent, command) => {
    ctx.controller.showCard({
      title: titleOfCommand(command),
      text: `${agent.helpIntro}\n\n${commandLines(await agent.commands())}`,
    });
  },
  hooks: (ctx, agent, command) =>
    showInCard(ctx.controller, titleOfCommand(command), async () => {
      const list = await agent.hooks();
      return list.hooks.length + list.problems.length > 0
        ? { sections: hookSections(ctx, list) }
        : { text: words()("chat.commands.no_hooks") };
    }),
  skills: (ctx, agent, command) =>
    showInCard(ctx.controller, titleOfCommand(command), async () => ({
      sections: [skillsSection(ctx, await agent.skills())],
    })),
};

export const SHARED_COMMANDS: ReadonlySet<string> = new Set(Object.keys(SHARED));

export async function runSharedCommand(
  command: TypedCommand,
  ctx: SharedContext,
  agent: CommandAgent,
): Promise<boolean> {
  if (!Object.hasOwn(SHARED, command.name)) return false;
  await SHARED[command.name](ctx, agent, command);
  return true;
}
