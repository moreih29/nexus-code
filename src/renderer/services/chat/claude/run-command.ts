import i18next from "i18next";
import { showToast } from "../../../components/ui/toast";
import { openClaudeTab } from "../../../state/operations/tabs";
import { useTabsStore } from "../../../state/stores/tabs";
import { showChanges } from "../../agent-sessions/actions";
import { closeTabWithConfirm } from "../../editor/save/close-tab";
import {
  APP_COMMANDS,
  branchTitle,
  COMMAND_LINKS,
  directoryArg,
  RESTART_AFTER,
  skillsOf,
  subtaskPrompt,
  terminalCommandOf,
} from "../app-commands";
import { copyAnswer, exportConversation } from "../conversation-commands";
import type { ChatItem, ToolCall } from "../model";
import { chatKey, revealPart, useChatStore } from "../store";
import {
  hooksMarkdown,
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

export interface AppCommandContext {
  controller: ChatController;
  workspaceId: string;
  tabId: string;
  cwd: string;
  rootPath: string;
  items: readonly ChatItem[];
  tools: Readonly<Record<string, ToolCall>>;
  summarize: (tool: ToolCall) => string;
  openFileTab: (path: string) => void;
  openUrl: (url: string) => void;
}

export async function runAppCommand(
  command: { name: string; args: string },
  ctx: AppCommandContext,
): Promise<void> {
  const t = i18next.t.bind(i18next);
  const { controller } = ctx;
  const title = `/${command.name}${command.args ? ` ${command.args}` : ""}`;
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
  switch (command.name) {
    case "btw": {
      if (!command.args) {
        showToast({ kind: "warning", message: t("chat.commands.btw_empty") });
        return;
      }
      const id = controller.showCard({ title, loading: true });
      try {
        const answer = await controller.askAside(command.args);
        controller.updateCard(id, { loading: false, text: answer ?? t("chat.commands.btw_none") });
      } catch (err) {
        controller.updateCard(id, { loading: false, error: (err as Error).message });
      }
      return;
    }
    case "copy":
      copyAnswer(ctx.items, command.args);
      return;
    case "export":
      await controller.loadWholeHistory();
      await exportConversation(
        {
          ...ctx,
          items: [...(controller.state.history?.items ?? []), ...controller.state.model.items],
          tools: { ...controller.state.history?.tools, ...controller.state.model.tools },
        },
        command.args,
        "Claude",
      );
      return;
    case "diff":
      showChanges(ctx.workspaceId);
      return;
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
    case "memory": {
      const id = controller.showCard({ title, loading: true });
      try {
        const files = memoryFilesOf(await controller.ask("get_context_usage"));
        controller.updateCard(id, {
          loading: false,
          files: files.map((file) => ({
            path: file.path,
            label: file.type ? `${file.type} · ${file.path}` : file.path,
          })),
          text: files.length === 0 ? t("chat.commands.memory_none") : undefined,
        });
      } catch (err) {
        controller.updateCard(id, { loading: false, error: (err as Error).message });
      }
      return;
    }
    case "permissions": {
      const id = controller.showCard({ title, loading: true });
      try {
        const state = permissionsOf(await controller.ask("list_permission_rules"));
        controller.updateCard(id, {
          loading: false,
          text: permissionsMarkdown(state, t, controller.addedDirectories()),
          files: permissionFiles(state).map((path) => ({ path, label: path })),
        });
      } catch (err) {
        controller.updateCard(id, { loading: false, error: (err as Error).message });
      }
      return;
    }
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
    case "hooks": {
      const id = controller.showCard({ title, loading: true });
      try {
        controller.updateCard(id, {
          loading: false,
          text: hooksMarkdown(await controller.ask("get_hooks_listing"), t),
        });
      } catch (err) {
        controller.updateCard(id, { loading: false, error: (err as Error).message });
      }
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
      const id = controller.showCard({ title, loading: true });
      try {
        const on = sandboxOn(await controller.ask("get_settings"));
        controller.updateCard(id, {
          loading: false,
          text: t(on ? "chat.commands.sandbox_is_on" : "chat.commands.sandbox_is_off"),
        });
      } catch (err) {
        controller.updateCard(id, { loading: false, error: (err as Error).message });
      }
      return;
    }
    case "fork": {
      const sessionId = controller.currentSession();
      if (!sessionId) {
        showToast({ kind: "warning", message: t("chat.commands.fork_none") });
        return;
      }
      const tab = openClaudeTab(ctx.workspaceId, {
        cwd: ctx.cwd,
        fork: { sessionId },
        ...ctx.controller.inherited(),
      });
      if (command.args) {
        const draft = { text: command.args, images: [], nonce: Date.now() };
        useChatStore
          .getState()
          .update(chatKey(ctx.workspaceId, tab.id), (prev) => ({ ...prev, draft }));
      }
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
        fork: { sessionId, ...(name ? { title: name } : {}) },
        ...controller.inherited(),
      });
      return;
    }
    case "subtask":
      if (!command.args) {
        showToast({ kind: "warning", message: t("chat.commands.subtask_empty") });
        return;
      }
      await controller.send(subtaskPrompt(command.args));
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
    case "skills": {
      const id = controller.showCard({ title, loading: true });
      try {
        const skills = skillsOf(await controller.ask("get_context_usage"));
        controller.updateCard(id, {
          loading: false,
          sections: [
            {
              title: t("chat.commands.skills_title", { count: skills.length }),
              empty: t("chat.commands.skills_none"),
              rows: skills.map((skill) => ({
                id: `${skill.source}/${skill.name}`,
                label: skill.name,
                detail: skill.source,
                actions: skill.path
                  ? [
                      {
                        label: t("chat.commands.open"),
                        run: () => ctx.openFileTab(skill.path ?? ""),
                      },
                    ]
                  : [],
              })),
            },
          ],
        });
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
    case "help": {
      const lines = APP_COMMANDS.map(
        (c) =>
          `- \`/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}\` — ${t(`chat.commands.describe.${c.name}`)}`,
      );
      controller.showCard({
        title,
        text: `${t("chat.commands.help_intro")}\n\n${lines.join("\n")}`,
      });
      return;
    }
    case "exit":
      await closeTabWithConfirm(ctx.workspaceId, ctx.tabId, { askIfRunning: false });
      return;
  }
}
