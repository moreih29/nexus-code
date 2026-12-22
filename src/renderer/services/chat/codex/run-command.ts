import i18next from "i18next";
import { showConfirmDialog } from "../../../components/ui/confirm-dialog";
import { showToast } from "../../../components/ui/toast";
import { openCodexTab } from "../../../state/operations/tabs";
import { useTabsStore } from "../../../state/stores/tabs";
import { planChatSettings } from "../../cli/chat-settings";
import { currentModelInfo } from "../model";
import {
  type CommandAgent,
  type CommandContext,
  runSharedCommand,
  showInCard,
  titleOfCommand,
} from "../shared-commands";
import {
  CODEX_INIT_PROMPT,
  codexCommandsListed,
  codexHooksOf,
  codexSkillsOf,
  codexStatusMarkdown,
  goalCommandOf,
  goalOf,
  reviewTargetOf,
} from "./commands";
import type { CodexController } from "./controller";

export interface CodexCommandContext extends CommandContext<CodexController> {
  profileId?: string;
}

function codexCommands(ctx: CodexCommandContext): CommandAgent {
  const { controller } = ctx;
  const t = i18next.t.bind(i18next);
  const cwds = [ctx.cwd];
  return {
    name: "Codex",
    helpIntro: t("chat.codex.commands.help_intro"),
    commands: async () =>
      codexCommandsListed(
        (name) => t(`chat.codex.commands.describe.${name}`),
        await controller.availableCollaborationModes(),
      ),
    conversation: async () => {
      await controller.loadWholeHistory();
      return controller.model;
    },
    skills: async () => codexSkillsOf(await controller.ask("skills/list", { cwds })),
    hooks: async () => codexHooksOf(await controller.ask("hooks/list", { cwds })),
    fork: () => {
      if (!controller.currentThread() || controller.model.items.length === 0) return null;
      const shown = useTabsStore.getState().byWorkspace[ctx.workspaceId]?.[ctx.tabId]?.title;
      const chosen = controller.inheritedChoice();
      return openCodexTab(ctx.workspaceId, {
        cwd: ctx.cwd,
        ...controller.inheritedInstructions(),
        fork: { ...controller.forkPoint(), ...(shown ? { title: shown } : {}) },
        profileId: controller.profileId,
        ...(chosen ? { chosen } : {}),
      }).id;
    },
  };
}

const IDLE_ONLY = new Set(["new", "compact", "review", "init"]);

async function runCompact({ controller }: CodexCommandContext): Promise<void> {
  await controller.prepareSend();
  if (controller.model.running) {
    showToast({ kind: "warning", message: i18next.t("chat.codex.commands.busy") });
    return;
  }
  const threadId = controller.currentThread();
  if (!threadId) throw new Error("Codex has no thread to compact");
  await controller.ask("thread/compact/start", { threadId });
}

export async function runCodexCommand(
  command: { name: string; args: string },
  ctx: CodexCommandContext,
): Promise<void> {
  const t = i18next.t.bind(i18next);
  const { controller } = ctx;
  const title = titleOfCommand(command);
  if (command.name === "compact") {
    if (command.args) {
      showToast({ kind: "warning", message: t("chat.codex.commands.compact_no_args") });
      return;
    }
    controller.markCompactAsked(true);
    try {
      await runCompact(ctx);
    } finally {
      controller.markCompactAsked(false);
    }
    return;
  }
  if (command.name === "review") await controller.prepareSend();
  const threadId = controller.currentThread();
  if (IDLE_ONLY.has(command.name) && controller.model.running) {
    showToast({ kind: "warning", message: t("chat.codex.commands.busy") });
    return;
  }
  if (await runSharedCommand(command, ctx, codexCommands(ctx))) return;
  switch (command.name) {
    case "fast":
      await runFast(controller, command.args);
      return;
    case "plan":
    case "default":
      if (command.args) throw new Error(t("chat.codex.commands.collaboration.usage"));
      await controller.setCollaborationMode(command.name);
      showToast({ kind: "info", message: t(`chat.codex.commands.collaboration.${command.name}`) });
      return;
    case "model":
    case "effort": {
      const plan = planChatSettings(
        "codex",
        controller.model,
        { [command.name]: command.args },
        true,
      );
      if (plan.model) await controller.setModel(plan.model);
      if (plan.effort) await controller.setEffort(plan.effort);
      return;
    }
    case "new":
      await controller.newThread();
      return;
    case "rename": {
      const name = command.args.trim();
      if (!name) {
        showToast({ kind: "warning", message: t("chat.codex.commands.rename_empty") });
        return;
      }
      if (!threadId) {
        showToast({ kind: "warning", message: t("chat.commands.fork_none") });
        return;
      }
      await controller.ask("thread/name/set", { threadId, name });
      return;
    }
    case "review":
      if (!threadId) throw new Error("Codex has no thread to review");
      await controller.ask("review/start", {
        threadId,
        target: reviewTargetOf(command.args),
        delivery: "inline",
      });
      return;
    case "init":
      await controller.send(CODEX_INIT_PROMPT);
      return;
    case "goal":
      await runGoal(ctx, title, command.args);
      return;
    case "status":
      controller.showCard({ title, text: codexStatusMarkdown(controller.model, ctx.cwd, t) });
      return;
    case "mcp":
      if (command.args === "refresh") await controller.listMcpServers();
      else await showMcp(ctx, title);
      return;
    case "logout": {
      const yes = await showConfirmDialog({
        title: t("chat.codex.commands.logout_title"),
        description: t("chat.codex.commands.logout_body"),
        confirmLabel: t("chat.codex.commands.logout"),
        variant: "destructive",
      });
      if (!yes) return;
      await controller.ask("account/logout");
      await controller.refreshAccount();
      return;
    }
  }
}

async function runFast(controller: CodexController, args: string): Promise<void> {
  const t = i18next.t.bind(i18next);
  const action = args.trim().toLowerCase();
  if (!["", "status", "on", "off"].includes(action)) {
    throw new Error(t("chat.codex.commands.fast_usage"));
  }
  await controller.prepareSend();
  if (!controller.model.init) {
    await controller.ask("model/list");
    controller.flushNow();
  }
  const model = controller.model;
  const tier = currentModelInfo(model.init?.models ?? [], model.model)?.fastTier;
  const threadId = controller.currentThread();
  if (!threadId) throw new Error("Codex has no thread");
  if (!tier && action !== "off") throw new Error(t("chat.codex.commands.fast_unavailable"));
  const active =
    tier && (model.serviceTier == null ? tier.isDefault : model.serviceTier === tier.id);
  const enabled = action === "status" ? active : action === "on" || (!action && !active);
  if (action !== "status") {
    try {
      await controller.setServiceTier(threadId, enabled && tier ? tier.id : "default");
    } catch (err) {
      if (err instanceof Error && err.message.includes("experimentalApi")) {
        throw new Error(t("chat.codex.commands.fast_restart"));
      }
      throw err;
    }
  }
  const message = t(enabled ? "chat.codex.commands.fast_on" : "chat.codex.commands.fast_off");
  showToast({
    kind: "info",
    message: enabled && tier?.description ? `${message} · ${tier.description}` : message,
  });
}

async function runGoal(ctx: CodexCommandContext, title: string, args: string): Promise<void> {
  const t = i18next.t.bind(i18next);
  const { controller } = ctx;
  const threadId = controller.currentThread();
  if (!threadId) {
    showToast({ kind: "warning", message: t("chat.codex.commands.goal_no_thread") });
    return;
  }
  const goal = goalCommandOf(args);
  if (goal.kind !== "show" && controller.state.card?.title.startsWith("/goal")) {
    controller.closeCard();
  }
  switch (goal.kind) {
    case "clear":
      if ((await controller.ask("thread/goal/clear", { threadId })).cleared === false) {
        showToast({ kind: "info", message: t("chat.codex.commands.goal_none") });
      }
      return;
    case "status":
      await controller.ask("thread/goal/set", { threadId, status: goal.status, origin: "user" });
      showToast({
        kind: "info",
        message: t(
          goal.status === "paused"
            ? "chat.codex.commands.goal_paused"
            : "chat.codex.commands.goal_resumed",
        ),
      });
      return;
    case "set":
      await controller.ask("thread/goal/set", {
        threadId,
        objective: goal.objective,
        status: "active",
        origin: "user",
      });
      return;
    case "show": {
      await showInCard(controller, title, async () => {
        const current = goalOf(await controller.ask("thread/goal/get", { threadId }));
        if (!current) return { text: t("chat.codex.commands.goal_none") };
        const status = t(`chat.codex.commands.goal_status.${current.status}`, {
          defaultValue: current.status,
        });
        const used = current.tokensUsed?.toLocaleString();
        const tokens = used ? ` · ${t("chat.codex.commands.goal_tokens", { used })}` : "";
        return { text: `${current.objective}\n\n${status}${tokens}` };
      });
      return;
    }
  }
}

async function showMcp(ctx: CodexCommandContext, title: string): Promise<void> {
  const t = i18next.t.bind(i18next);
  await showInCard(ctx.controller, title, async () => {
    const servers = await ctx.controller.listMcpServers();
    const status = (word: string) =>
      t(`chat.codex.commands.mcp_status.${word}`, { defaultValue: word });
    return {
      sections: [
        {
          title: t("chat.codex.commands.mcp_title", { count: servers.length }),
          empty: t("chat.codex.commands.mcp_none"),
          rows: servers.map((server) => ({
            id: server.name,
            label: server.name,
            detail: [
              server.status ? status(server.status) : undefined,
              t("chat.codex.commands.mcp_tools", { count: server.tools }),
            ]
              .filter(Boolean)
              .join(" · "),
            actions: [],
          })),
        },
      ],
    };
  });
}
