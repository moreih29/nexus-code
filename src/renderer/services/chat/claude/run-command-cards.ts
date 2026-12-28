import i18next from "i18next";
import { showConfirmDialog } from "../../../components/ui/confirm-dialog";
import { showToast } from "../../../components/ui/toast";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import { openTerminal } from "../../terminal/open-terminal";
import { queueStartupInput } from "../../terminal/pty-client";
import { agentCommandLine } from "../../workspace/tasks";
import { shownFailure } from "../failure-text";
import type { CardSection } from "../store";
import {
  backgroundSessionsOf,
  type PluginAction,
  planOf,
  pluginResultOf,
  pluginsOf,
} from "./command-data";
import type { AppCommandContext } from "./run-command";
import { firstVersionOf } from "./versions";

export async function showTasks(
  ctx: AppCommandContext,
  title: string,
  workflows: boolean,
  cardId?: string,
): Promise<void> {
  const t = i18next.t.bind(i18next);
  const { controller } = ctx;
  const id = cardId ?? controller.showCard({ title, loading: true });
  const again = () => void showTasks(ctx, title, workflows, id);
  const failed = (err: Error) => showToast({ kind: "error", message: shownFailure(err.message) });
  const status = (word: string) => t(`chat.commands.status.${word}`, { defaultValue: word });

  const tasks = Object.values(controller.state.model.tasks).filter((task) =>
    workflows ? task.type === "local_workflow" : task.status === "running",
  );
  const own: CardSection = {
    title: t(workflows ? "chat.commands.workflows_title" : "chat.commands.tasks_title"),
    empty: t(workflows ? "chat.commands.workflows_none" : "chat.commands.tasks_none"),
    rows: tasks.map((task) => ({
      id: task.taskId,
      label: task.description || task.taskId,
      detail: status(task.status),
      actions:
        task.status === "running"
          ? [
              {
                label: t("chat.commands.stop"),
                run: () => void controller.stopTask(task.taskId).then(again, failed),
              },
            ]
          : [],
    })),
  };
  if (workflows) {
    controller.updateCard(id, { loading: false, sections: [own] });
    return;
  }

  const sections = [own];
  let error: string | undefined;
  try {
    const run = unwrapIpcResult(
      await ipcCallResult("chat", "cli", {
        workspaceId: ctx.workspaceId,
        cwd: ctx.cwd,
        profileId: ctx.controller.profileId,
        command: { kind: "agents" },
      }),
    );
    if (run.code !== 0) throw new Error(run.stderr.trim() || `claude agents: ${run.code}`);
    sections.push({
      title: t("chat.commands.background_title"),
      empty: t("chat.commands.background_none"),
      rows: backgroundSessionsOf(run.stdout).map((session) => ({
        id: session.id,
        label: session.name === session.id ? session.id : `${session.name} · ${session.id}`,
        detail: status(session.status),
        actions: [
          {
            label: t("chat.commands.open"),
            run: () => {
              const { tabId } = openTerminal({
                workspaceId: ctx.workspaceId,
                cwd: ctx.cwd,
                profile: ctx.controller.profileId,
              });
              queueStartupInput(ctx.workspaceId, tabId, () => `claude attach ${session.id}\r`);
            },
          },
          ...(session.status === "stopped"
            ? []
            : [
                {
                  label: t("chat.commands.stop"),
                  run: () =>
                    void ipcCallResult("chat", "cli", {
                      workspaceId: ctx.workspaceId,
                      cwd: ctx.cwd,
                      profileId: ctx.controller.profileId,
                      command: { kind: "stop", id: session.id },
                    })
                      .then((result) => {
                        const stopped = unwrapIpcResult(result);
                        if (stopped.code !== 0) {
                          throw new Error(stopped.stderr.trim() || `claude stop: ${stopped.code}`);
                        }
                      })
                      .then(again, failed),
                },
              ]),
        ],
      })),
    });
  } catch (err) {
    error = (err as Error).message;
  }
  controller.updateCard(id, { loading: false, sections, error });
}

export async function runPlan(ctx: AppCommandContext, args: string): Promise<void> {
  const t = i18next.t.bind(i18next);
  const { controller } = ctx;
  const open = args.toLowerCase() === "open";
  const inPlan = controller.state.model.permissionMode === "plan";
  if (open || (!args && inPlan)) {
    if (!controller.supports("get_plan")) {
      const version = firstVersionOf("get_plan");
      showToast({ kind: "warning", message: t("chat.commands.plan_needs_version", { version }) });
      return;
    }
    const plan = planOf(await controller.ask("get_plan"));
    if (!plan) {
      showToast({ kind: "info", message: t("chat.commands.plan_none") });
      return;
    }
    if (open && plan.path) {
      ctx.openFileTab(plan.path);
      return;
    }
    controller.showCard({
      title: t("chat.commands.plan_title"),
      text: plan.content,
      files: plan.path ? [{ path: plan.path, label: plan.path }] : undefined,
    });
    return;
  }
  if (!inPlan) await controller.setPermissionMode("plan");
  if (args) await controller.send(args);
  else showToast({ kind: "info", message: t("chat.commands.plan_on") });
}

export function failed(err: Error): void {
  showToast({ kind: "error", message: shownFailure(err.message) });
}

export function runInTerminal(ctx: AppCommandContext, command: string, argument: string): void {
  const { tabId } = openTerminal({
    workspaceId: ctx.workspaceId,
    cwd: ctx.cwd,
    profile: ctx.controller.profileId,
  });
  queueStartupInput(
    ctx.workspaceId,
    tabId,
    (shellPath) => agentCommandLine(command, argument, shellPath) ?? "",
  );
}

export async function showPlugins(
  ctx: AppCommandContext,
  title: string,
  cardId?: string,
): Promise<void> {
  const t = i18next.t.bind(i18next);
  const { controller } = ctx;
  const id = cardId ?? controller.showCard({ title, loading: true });
  const again = () => void showPlugins(ctx, title, id);
  const browse: CardSection = {
    title: t("chat.commands.marketplace_title"),
    empty: "",
    rows: [
      {
        id: "browse",
        label: t("chat.commands.marketplace_hint"),
        actions: [
          {
            label: t("chat.commands.marketplace_open"),
            run: () => runInTerminal(ctx, "claude", "/plugin"),
          },
        ],
      },
    ],
  };
  try {
    const run = unwrapIpcResult(
      await ipcCallResult("chat", "cli", {
        workspaceId: ctx.workspaceId,
        cwd: ctx.cwd,
        profileId: ctx.controller.profileId,
        command: { kind: "plugins" },
      }),
    );
    if (run.code !== 0) throw new Error(run.stderr.trim() || `claude plugin list: ${run.code}`);
    const change = (action: PluginAction, plugin: string, scope: string) => () =>
      void changePlugin(ctx, action, plugin, scope).then(again);
    const installed: CardSection = {
      title: t("chat.commands.plugins_title"),
      empty: t("chat.commands.plugins_none"),
      rows: pluginsOf(run.stdout).map((plugin) => {
        const scoped =
          plugin.scope === "user" || plugin.scope === "project" || plugin.scope === "local";
        return {
          id: `${plugin.scope}/${plugin.id}`,
          label: plugin.id,
          detail: [
            plugin.version,
            plugin.scope,
            t(plugin.enabled ? "chat.commands.plugin_on" : "chat.commands.plugin_off"),
          ]
            .filter(Boolean)
            .join(" · "),
          actions: scoped
            ? [
                plugin.enabled
                  ? {
                      label: t("chat.commands.plugin_disable"),
                      run: change("disable", plugin.id, plugin.scope),
                    }
                  : {
                      label: t("chat.commands.plugin_enable"),
                      run: change("enable", plugin.id, plugin.scope),
                    },
                {
                  label: t("chat.commands.plugin_update"),
                  run: change("update", plugin.id, plugin.scope),
                },
                {
                  label: t("chat.commands.plugin_uninstall"),
                  run: () =>
                    void showConfirmDialog({
                      title: t("chat.commands.plugin_uninstall_title", { name: plugin.id }),
                      description: t("chat.commands.plugin_uninstall_body"),
                      confirmLabel: t("chat.commands.plugin_uninstall"),
                      variant: "destructive",
                    }).then((yes) =>
                      yes ? change("uninstall", plugin.id, plugin.scope)() : undefined,
                    ),
                },
              ]
            : [],
        };
      }),
    };
    controller.updateCard(id, { loading: false, sections: [installed, browse] });
  } catch (err) {
    controller.updateCard(id, {
      loading: false,
      sections: [browse],
      error: (err as Error).message,
    });
  }
}

export async function changePlugin(
  ctx: AppCommandContext,
  action: PluginAction,
  plugin: string,
  scope?: string,
): Promise<void> {
  try {
    const run = unwrapIpcResult(
      await ipcCallResult("chat", "cli", {
        workspaceId: ctx.workspaceId,
        cwd: ctx.cwd,
        profileId: ctx.controller.profileId,
        command: {
          kind: "plugin",
          action,
          plugin,
          ...(scope === "user" || scope === "project" || scope === "local" ? { scope } : {}),
        },
      }),
    );
    const result = pluginResultOf(run);
    showToast({ kind: result.ok ? "info" : "error", message: shownFailure(result.message) });
    if (result.ok) await ctx.controller.reloadPlugins();
  } catch (err) {
    failed(err as Error);
  }
}
