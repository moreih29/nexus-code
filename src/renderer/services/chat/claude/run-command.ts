import i18next from "i18next";
import { showToast } from "../../../components/ui/toast";
import { openClaudeTab } from "../../../state/operations/tabs";
import { useTabsStore } from "../../../state/stores/tabs";
import { closeTabWithConfirm } from "../../editor/save/close-tab";
import {
  appCommandsBeside,
  branchTitle,
  COMMAND_LINKS,
  directoryArg,
  forkTitle,
  RESTART_AFTER,
  skillsOf,
  subtaskPrompt,
  terminalCommandOf,
} from "../app-commands";
import {
  type CommandAgent,
  type CommandContext,
  runSharedCommand,
  showInCard,
  titleOfCommand,
} from "../shared-commands";
import { revealPart } from "../store";
import {
  claudeHooksOf,
  memoryFilesOf,
  permissionFiles,
  permissionsMarkdown,
  permissionsOf,
  sandboxOn,
} from "./command-data";
import type { ChatController } from "./controller";

import {
  changePlugin,
  failed,
  runInTerminal,
  runPlan,
  showPlugins,
  showTasks,
} from "./run-command-cards";

export interface AppCommandContext extends CommandContext<ChatController> {
  openUrl: (url: string) => void;
}

function claudeCommands(ctx: AppCommandContext): CommandAgent {
  const { controller } = ctx;
  const t = i18next.t.bind(i18next);
  return {
    name: "Claude",
    helpIntro: t("chat.commands.help_intro"),
    commands: async () => appCommandsBeside([], (name) => t(`chat.commands.describe.${name}`)),
    conversation: async () => {
      await controller.loadWholeHistory();
      const { history, model } = controller.state;
      return {
        items: [...(history?.items ?? []), ...model.items],
        tools: { ...history?.tools, ...model.tools },
      };
    },
    skills: async () => skillsOf(await controller.ask("get_context_usage")),
    hooks: async () => claudeHooksOf(await controller.ask("get_hooks_listing")),
    fork: () => {
      const sessionId = controller.currentSession();
      if (!sessionId) return null;
      return openClaudeTab(ctx.workspaceId, {
        cwd: ctx.cwd,
        fork: { sessionId },
        ...controller.inherited(),
      }).id;
    },
  };
}

export async function runAppCommand(
  command: { name: string; args: string },
  ctx: AppCommandContext,
): Promise<void> {
  const t = i18next.t.bind(i18next);
  const { controller } = ctx;
  const title = titleOfCommand(command);
  const link = COMMAND_LINKS[command.name];
  if (link) {
    ctx.openUrl(link);
    return;
  }
  const terminal = terminalCommandOf(command.name, command.args);
  if (terminal) {
    const line = `${terminal.command}${terminal.argument ? ` ${terminal.argument}` : ""}`;
    runInTerminal(ctx, terminal.command, terminal.argument);
    controller.showCard({
      title,
      text: t("chat.commands.in_terminal", { command: line }),
      sections: RESTART_AFTER.has(command.name)
        ? [
            {
              title: t("chat.commands.restart_after"),
              empty: "",
              rows: [
                {
                  id: "restart",
                  label: t("chat.commands.restart_hint"),
                  actions: [
                    {
                      label: t("chat.commands.restart"),
                      run: () => {
                        controller.closeCard();
                        void controller.restart().catch(failed);
                      },
                    },
                  ],
                },
              ],
            },
          ]
        : undefined,
    });
    return;
  }
  if (await runSharedCommand(command, ctx, claudeCommands(ctx))) return;
  switch (command.name) {
    case "btw": {
      if (!command.args) {
        showToast({ kind: "warning", message: t("chat.commands.btw_empty") });
        return;
      }
      await showInCard(controller, title, async () => ({
        text: (await controller.askAside(command.args)) ?? t("chat.commands.btw_none"),
      }));
      return;
    }
    case "status":
      revealPart(controller.key, "status");
      return;
    case "plan":
      await runPlan(ctx, command.args);
      return;
    case "remote-control": {
      const model = controller.state.model;
      if (model.init && !model.init.remoteControl) {
        showToast({ kind: "warning", message: t("chat.commands.remote_unavailable") });
        return;
      }
      if (!model.init || model.process !== "running") {
        showToast({ kind: "warning", message: t("chat.commands.remote_not_ready") });
        return;
      }
      const { enabled } = await controller.setRemoteControl();
      showToast({
        kind: "info",
        message: t(enabled ? "chat.commands.remote_on" : "chat.commands.remote_off"),
      });
      if (enabled) revealPart(controller.key, "status");
      return;
    }
    case "memory":
      await showInCard(controller, title, async () => {
        const files = memoryFilesOf(await controller.ask("get_context_usage"));
        return {
          files: files.map((file) => ({
            path: file.path,
            label: file.type ? `${file.type} · ${file.path}` : file.path,
          })),
          text: files.length === 0 ? t("chat.commands.memory_none") : undefined,
        };
      });
      return;
    case "permissions":
      await showInCard(controller, title, async () => {
        const state = permissionsOf(await controller.ask("list_permission_rules"));
        return {
          text: permissionsMarkdown(state, t, controller.addedDirectories()),
          files: permissionFiles(state).map((path) => ({ path, label: path })),
        };
      });
      return;
    case "add-dir": {
      const path = directoryArg(command.args, ctx.cwd);
      if (!path) {
        showToast({ kind: "warning", message: t("chat.commands.add_dir_empty") });
        return;
      }
      const dirs = controller.addedDirectories();
      if (!dirs.includes(path)) {
        await controller.applyFlags({ permissions: { additionalDirectories: [...dirs, path] } });
      }
      showToast({ kind: "info", message: t("chat.commands.added_dir", { path }) });
      return;
    }
    case "sandbox": {
      const arg = command.args.toLowerCase();
      if (arg === "on" || arg === "off") {
        await controller.applyFlags({ sandbox: { enabled: arg === "on" } });
        showToast({ kind: "info", message: t(`chat.commands.sandbox_${arg}`) });
        return;
      }
      if (arg) {
        showToast({ kind: "warning", message: t("chat.commands.sandbox_usage") });
        return;
      }
      await showInCard(controller, title, async () => ({
        text: t(
          sandboxOn(await controller.ask("get_settings"))
            ? "chat.commands.sandbox_is_on"
            : "chat.commands.sandbox_is_off",
        ),
      }));
      return;
    }
    case "branch": {
      const sessionId = controller.currentSession();
      if (!sessionId) {
        showToast({ kind: "warning", message: t("chat.commands.fork_none") });
        return;
      }
      const shown = useTabsStore.getState().byWorkspace[ctx.workspaceId]?.[ctx.tabId]?.title;
      const name = branchTitle(command.args, shown);
      openClaudeTab(ctx.workspaceId, {
        cwd: ctx.cwd,
        fork: { sessionId, ...forkTitle(name) },
        ...controller.inherited(),
      });
      return;
    }
    case "subtask":
      if (!command.args) {
        showToast({ kind: "warning", message: t("chat.commands.subtask_empty") });
        return;
      }
      await controller.send(subtaskPrompt(command.args), [], ctx.from);
      return;
    case "tasks":
    case "workflows":
      await showTasks(ctx, title, command.name === "workflows");
      return;
    case "background": {
      if (controller.state.model.running) {
        showToast({ kind: "warning", message: t("chat.commands.background_busy") });
        return;
      }
      if (!controller.currentSession() && !command.args) {
        showToast({ kind: "warning", message: t("chat.commands.background_empty") });
        return;
      }
      const id = controller.showCard({ title, loading: true });
      try {
        const sent = await controller.sendToBackground(command.args);
        showToast({ kind: "info", message: t("chat.commands.background_sent", { id: sent }) });
        await closeTabWithConfirm(ctx.workspaceId, ctx.tabId, { askIfRunning: false });
      } catch (err) {
        controller.updateCard(id, { loading: false, error: (err as Error).message });
      }
      return;
    }
    case "plugin": {
      const [verb, ...rest] = command.args.split(/\s+/).filter(Boolean);
      if (!verb) {
        await showPlugins(ctx, title);
        return;
      }
      if (verb.toLowerCase() !== "install" || rest.length !== 1) {
        showToast({ kind: "warning", message: t("chat.commands.plugin_usage") });
        return;
      }
      await changePlugin(ctx, "install", rest[0]);
      await showPlugins(ctx, "/plugin");
      return;
    }
  }
}
