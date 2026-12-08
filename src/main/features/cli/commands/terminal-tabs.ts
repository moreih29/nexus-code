import type { CliTabInfo } from "../../../../shared/cli/ui";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, exactArgs, type ParsedArgs } from "../args";
import { type CliContext, CliError, mayChange, resolveTab, resolveWorkspace } from "../context";
import { table } from "../format";
import { rendererRoot } from "../paths";
import { type CliCommand, type CliOutput, output } from "../registry";
import { DEVICE_FLAG, deviceFlag, resolveDevice } from "../remote";
import { mayExecute } from "../sandbox";
import { closePeerTab } from "./chat-remote";
import { WORKSPACE_FLAG } from "./flags";

import { resolveAnyTab, resolveTerminal, workspaceTabs } from "./terminal-support";

export const tabList: CliCommand = {
  path: ["tab", "list"],
  summary: "List a workspace's tabs, including chats, notes and terminals",
  details: 'An editor with changes not saved is marked "(unsaved)".',
  flags: {
    workspace: WORKSPACE_FLAG,
    unsaved: { type: "boolean", description: "Only the tabs with unsaved changes" },
  },
  async run(ctx, { flags }) {
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const onlyUnsaved = flags.unsaved === true;
    const tabs = (await workspaceTabs(ctx, workspace.id)).filter(
      (t) => !onlyUnsaved || t.unsaved === true,
    );
    const rows = tabs.map((t) => [
      shortId(t.id),
      t.type,
      t.id === ctx.caller.tabId
        ? `${t.title} (this terminal)`
        : t.unsaved
          ? `${t.title} (unsaved)`
          : t.title,
      t.url ?? t.filePath ?? t.cwd ?? "",
    ]);
    const none = onlyUnsaved
      ? `No unsaved changes in ${workspace.name}'s tabs.`
      : `No tabs in ${workspace.name}.`;
    return output(table(["ID", "TYPE", "TITLE", "WHERE"], rows) || none, tabs);
  },
};

async function unsavedTargets(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  positionals: readonly string[],
  all: boolean,
): Promise<CliTabInfo[]> {
  if (!all) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    return [await resolveAnyTab(ctx, workspace, selector)];
  }
  exactArgs(positionals);
  return (await workspaceTabs(ctx, workspace.id)).filter((t) => t.unsaved === true);
}

export function shownPath(workspace: WorkspaceMeta, filePath: string): string {
  const root = rendererRoot(workspace);
  return filePath.startsWith(`${root}/`) ? filePath.slice(root.length + 1) : filePath;
}

function fileTabCommand(verb: "save" | "revert"): CliCommand {
  const saving = verb === "save";
  return {
    path: ["tab", verb],
    summary: saving
      ? "Save an editor's unsaved changes to its file"
      : "Drop an editor's unsaved changes for what is on its file",
    args: "[tab]",
    details: saving
      ? "TAB is an editor, or a diff whose right side is the working tree. A file changed on\n" +
        "disk since it was opened is not overwritten: the user chooses in the app, or revert\n" +
        "takes what is on disk. An untitled tab is saved in the app, where it gets its name."
      : "TAB is an editor, or a diff whose right side is the working tree. What was typed and\n" +
        "not saved is lost.",
    flags: {
      workspace: WORKSPACE_FLAG,
      all: {
        type: "boolean",
        description: saving
          ? "Save every tab with unsaved changes"
          : "Revert every tab with unsaved changes",
      },
    },
    async run(ctx, { positionals, flags }) {
      const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
      const all = flags.all === true;
      const targets = await unsavedTargets(ctx, workspace, positionals, all);
      if (targets.length === 0) {
        return output(`No unsaved changes in ${workspace.name}'s tabs.`, []);
      }
      await mayChange(ctx, workspace, {
        kind: saving ? "tabSave" : "tabRevert",
        detail: targets.map((t) => t.title).join('", "'),
      });
      const lines: string[] = [];
      const results: { tabId: string; filePath?: string; done: boolean; error?: string }[] = [];
      for (const tab of targets) {
        try {
          const args = { workspaceId: workspace.id, tabId: tab.id };
          const { filePath, done } = saving
            ? await ctx.services.ui("tab.save", args).then((r) => ({ ...r, done: r.saved }))
            : await ctx.services.ui("tab.revert", args).then((r) => ({ ...r, done: r.reverted }));
          const file = shownPath(workspace, filePath);
          lines.push(
            done
              ? `${saving ? "Saved" : "Reverted"} ${file} (tab ${shortId(tab.id)}).`
              : `${file} had no unsaved changes (tab ${shortId(tab.id)}).`,
          );
          results.push({ tabId: tab.id, filePath, done });
        } catch (error) {
          if (!all) throw error;
          const message = error instanceof Error ? error.message : String(error);
          lines.push(`Left ${tab.title} (tab ${shortId(tab.id)}): ${message}.`);
          results.push({ tabId: tab.id, done: false, error: message });
        }
      }
      const failed = results.some((r) => r.error !== undefined);
      return output(lines.join("\n"), all ? results : results[0], failed ? { exitCode: 1 } : {});
    },
  };
}

export const tabSave = fileTabCommand("save");
export const tabRevert = fileTabCommand("revert");

export const tabShow: CliCommand = {
  path: ["tab", "show"],
  summary: "Show a tab to the user, switching to its workspace if need be",
  args: "<tab>",
  flags: { workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveAnyTab(ctx, workspace, selector);
    await ctx.services.ui("tab.show", {
      workspaceId: workspace.id,
      tabId: tab.id,
      caller: ctx.caller,
    });
    return output(`Showing ${tab.title} (${shortId(tab.id)}) in ${workspace.name}.`, {
      tabId: tab.id,
      workspaceId: workspace.id,
    });
  },
};

type BulkClose = "others" | "right" | "saved" | "all";

function bulkCloseFlag(flags: ParsedArgs["flags"]): BulkClose | null {
  const given = (["others", "right", "saved", "all"] as const).filter(
    (name) => flags[name] === true,
  );
  if (given.length > 1) throw new CliUsageError("give one of --others, --right, --saved and --all");
  return given[0] ?? null;
}

function bulkTargets(
  tabs: readonly CliTabInfo[],
  bulk: BulkClose,
  of: CliTabInfo | undefined,
): CliTabInfo[] {
  const scoped = of ? tabs.filter((t) => t.groupId === of.groupId) : tabs;
  switch (bulk) {
    case "others":
      return scoped.filter((t) => t.id !== of?.id && t.pinned !== true);
    case "right":
      return scoped
        .slice(scoped.findIndex((tab) => tab.id === of?.id) + 1)
        .filter((tab) => !tab.pinned);
    case "saved":
      return scoped.filter((t) => t.type === "editor" && t.unsaved !== true);
    case "all":
      return [...scoped];
  }
}

async function closeTabs(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  targets: readonly CliTabInfo[],
  force: boolean,
): Promise<CliOutput> {
  const closed: CliTabInfo[] = [];
  const left: { tab: CliTabInfo; reason: string }[] = [];
  for (const tab of targets) {
    if (tab.id === ctx.caller.tabId) {
      left.push({ tab, reason: "it is this terminal" });
      continue;
    }
    try {
      await ctx.services.ui("tab.close", { workspaceId: workspace.id, tabId: tab.id, force });
      closed.push(tab);
    } catch (error) {
      left.push({ tab, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  const lines = [
    `Closed ${closed.length} tab${closed.length === 1 ? "" : "s"} in ${workspace.name}.`,
    ...left.map(({ tab, reason }) => `Left ${tab.title} (${shortId(tab.id)}) open: ${reason}.`),
  ];
  return output(
    lines.join("\n"),
    {
      workspaceId: workspace.id,
      closed: closed.map((t) => t.id),
      left: left.map(({ tab, reason }) => ({ tabId: tab.id, reason })),
    },
    left.some(({ tab }) => tab.id !== ctx.caller.tabId) ? { exitCode: 1 } : {},
  );
}

export const tabClose: CliCommand = {
  path: ["tab", "close"],
  summary: "Close a tab, or many as the tab bar's menu does",
  args: "[tab]",
  details:
    "A tab with unsaved changes is left open. So is a terminal running a program, unless --force.\n" +
    "--others closes the other tabs of TAB's group but the pinned ones; --saved, the editors\n" +
    "with nothing unsaved; --right, unpinned tabs to the right; --all, every tab. --saved and --all without TAB close those of\n" +
    "every group. This terminal is never closed; nexus exits 1 when it left another open.",
  flags: {
    workspace: WORKSPACE_FLAG,
    force: { type: "boolean", description: "Close a terminal even while a program runs in it" },
    others: { type: "boolean", description: "The other tabs of TAB's group, pinned ones aside" },
    right: { type: "boolean", description: "The tabs to the right of TAB, pinned ones aside" },
    saved: { type: "boolean", description: "The editors with nothing unsaved" },
    all: { type: "boolean", description: "Every tab, pinned ones too" },
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const bulk = bulkCloseFlag(flags);
    const force = flags.force === true;
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      if (bulk !== null) throw new CliUsageError(`--${bulk} is for this computer's tabs`);
      const [selector] = exactArgs(positionals, "tab") as [string];
      return closePeerTab(ctx, device, flags, selector);
    }
    if (bulk !== null) {
      if (positionals.length > 1) {
        throw new CliUsageError(`unexpected argument "${positionals[1]}"`);
      }
      const [selector] = positionals;
      if ((bulk === "others" || bulk === "right") && selector === undefined) {
        throw new CliUsageError(`missing <tab>: --${bulk} needs a tab in the group`);
      }
      const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
      const tabs = await workspaceTabs(ctx, workspace.id);
      const of =
        selector === undefined
          ? undefined
          : resolveTab(ctx, tabs, selector, `tab in ${workspace.name}`);
      const targets = bulkTargets(tabs, bulk, of);
      if (targets.length === 0) return output("No tabs to close.", { closed: [], left: [] });
      await mayChange(ctx, workspace, {
        kind: "tabClose",
        detail: targets.map((t) => t.title).join('", "'),
        ...(targets.some((t) => t.type === "terminal") ? { terminal: true } : {}),
      });
      return closeTabs(ctx, workspace, targets, force);
    }
    const [selector] = exactArgs(positionals, "tab") as [string];
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveAnyTab(ctx, workspace, selector);
    if (tab.id === ctx.caller.tabId) {
      throw new CliError("that is this terminal; close it in the app or exit its shell");
    }
    await mayChange(ctx, workspace, {
      kind: "tabClose",
      detail: tab.title,
      ...(tab.type === "terminal" ? { terminal: true } : {}),
    });
    await ctx.services.ui("tab.close", { workspaceId: workspace.id, tabId: tab.id, force });
    return output(`Closed ${tab.title} (${shortId(tab.id)}).`, {
      tabId: tab.id,
      workspaceId: workspace.id,
    });
  },
};

export const terminalReopen: CliCommand = {
  path: ["terminal", "reopen"],
  args: "<tab>",
  summary: "Reopen an exited terminal using its saved shell and directory",
  flags: { workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveTerminal(ctx, workspace, selector);
    if (!tab.dead) throw new CliError("that terminal has not exited");
    await mayExecute(ctx, workspace, { kind: "terminalNew", detail: tab.title });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    await ctx.services.ui("terminal.reopen", ref, 40_000);
    return output(`Reopened ${tab.title} (${shortId(tab.id)}).`, ref);
  },
};
