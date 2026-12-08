import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import {
  WORKSPACE_COLOR_AUTO,
  WORKSPACE_COLORS,
  type WorkspaceColor,
  WorkspaceColorSchema,
} from "../../../../shared/types/workspace-color";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, exactArgs } from "../args";
import {
  type CliContext,
  CliError,
  describeLocation,
  mayChange,
  resolveWorkspace,
  type WorkspaceMove,
} from "../context";
import { absolutePath } from "../paths";
import { type CliCommand, output } from "../registry";

import {
  orderedWorkspaces,
  status,
  workspaceCurrent,
  workspaceJson,
  workspaceList,
  workspaceSwitch,
  worktreeFamily,
  worktreeList,
  worktreeSwitch,
} from "./workspace-list";
import {
  locationBeside,
  TASK_TIMEOUT_MS,
  worktreeClaudeCreate,
  worktreeClaudeRemove,
  worktreeNew,
  worktreeRemove,
} from "./workspace-worktrees";

const COLOR_FLAG = {
  type: "string",
  value: "COLOR",
  description: `One of ${WORKSPACE_COLORS.join(", ")}, or ${WORKSPACE_COLOR_AUTO} for the app's own pick`,
} as const;

export function colorFlag(value: unknown): WorkspaceColor | undefined {
  if (value === undefined) return undefined;
  const parsed = WorkspaceColorSchema.safeParse(String(value).trim().toLowerCase());
  if (!parsed.success) {
    throw new CliUsageError(
      `--color is one of ${WORKSPACE_COLORS.join(", ")}, or ${WORKSPACE_COLOR_AUTO}`,
    );
  }
  return parsed.data;
}

const workspaceAdd: CliCommand = {
  path: ["workspace", "add"],
  summary: "Add a folder to the app as a workspace, on this terminal's host",
  args: "<folder>",
  details:
    "As Add Workspace in the app: the folder, from this terminal's directory, goes at the end\n" +
    "of the sidebar, named after it unless --name. An SSH or WSL terminal adds a folder on its\n" +
    "own host, reached as its workspace is. It connects once it is first shown, so --show it\n" +
    "or click it. --color gives it a color, as the sidebar's menu does. A folder already in\n" +
    "the list gives that workspace as it is.",
  flags: {
    name: { type: "string", value: "NAME", description: "The name the sidebar shows" },
    color: COLOR_FLAG,
    show: { type: "boolean", description: "Show it to the user" },
  },
  async run(ctx, { positionals, flags }) {
    const [input] = exactArgs(positionals, "folder") as [string];
    const caller = resolveWorkspace(ctx, undefined);
    const location = locationBeside(caller.location, absolutePath(ctx, caller, input));
    const name = (flags.name as string | undefined)?.trim() || undefined;
    const color = colorFlag(flags.color);
    const { workspace, added } = await ctx.services.addWorkspace(location, name, color);
    if (flags.show === true) await ctx.services.ui("workspace.show", { workspaceId: workspace.id });
    const what = added ? "Added" : "Already listed";
    return output(
      `${what}: ${workspace.name} (${shortId(workspace.id)}) ${describeLocation(workspace)}`,
      { ...workspaceJson(ctx, workspace), added },
    );
  },
};

const workspaceRemove: CliCommand = {
  path: ["workspace", "remove"],
  summary: "Remove a workspace and its worktrees' tasks from the app, keeping the folders",
  args: "<workspace>",
  details:
    "As Remove Workspace in the app: its terminals and those of its worktrees close, programs\n" +
    "running in them included, and they leave the sidebar. No folder is deleted: the\n" +
    "worktrees stay on disk with their branches. It is refused with unsaved files, and for\n" +
    "this terminal's own workspace. The user is asked first, as for other changes outside\n" +
    "this terminal's workspace. A worktree goes with nexus worktree remove.",
  async run(ctx, { positionals }) {
    const [selector] = exactArgs(positionals, "workspace") as [string];
    const target = resolveWorkspace(ctx, selector);
    if (target.task) {
      throw new CliError(`${target.name} is a worktree; remove it with nexus worktree remove`);
    }
    const family = worktreeFamily(ctx, target);
    if (family.some((w) => w.id === ctx.caller.workspaceId)) {
      throw new CliError("this terminal is in that workspace; remove it from another terminal");
    }
    await mayChange(ctx, target, { kind: "workspaceRemove" });
    await ctx.services.ui("workspace.remove", { workspaceId: target.id }, TASK_TIMEOUT_MS);
    const tasks = family.length - 1;
    const withTasks = tasks > 0 ? ` with its ${tasks} worktree task${tasks === 1 ? "" : "s"}` : "";
    return output(
      `Removed workspace ${target.name} (${shortId(target.id)})${withTasks}; folders are kept.`,
      {
        id: target.id,
        name: target.name,
        location: target.location,
        tasks: family.slice(1).map((w) => w.id),
      },
    );
  },
};

function sidebarWorkspace(ctx: CliContext, selector: string): WorkspaceMeta {
  const workspace = resolveWorkspace(ctx, selector);
  const parentId = workspace.task?.parentId;
  if (parentId !== undefined) {
    const parent = ctx.services.listWorkspaces().find((w) => w.id === parentId);
    throw new CliError(
      `${workspace.name} is a worktree, under ${parent ? parent.name : "its workspace"} in the sidebar`,
    );
  }
  return workspace;
}

function workspacePinCommand(pinned: boolean): CliCommand {
  return {
    path: ["workspace", pinned ? "pin" : "unpin"],
    summary: pinned
      ? "Pin a workspace to the top of the sidebar, as its pin does"
      : "Unpin a workspace",
    args: "<workspace>",
    details: pinned
      ? "It goes last among the pinned ones; nexus workspace move puts it elsewhere."
      : "It goes last among the workspaces not pinned.",
    async run(ctx, { positionals }) {
      const [selector] = exactArgs(positionals, "workspace") as [string];
      const target = sidebarWorkspace(ctx, selector);
      if (target.pinned === pinned) {
        return output(
          `${target.name} is ${pinned ? "already" : "not"} pinned.`,
          workspaceJson(ctx, target),
        );
      }
      await mayChange(ctx, target, { kind: "workspacePin" });
      const changed = ctx.services.pinWorkspace(target.id, pinned);
      return output(
        `${pinned ? "Pinned" : "Unpinned"} ${changed.name} (${shortId(changed.id)}).`,
        workspaceJson(ctx, changed),
      );
    },
  };
}

const workspaceEdit: CliCommand = {
  path: ["workspace", "edit"],
  summary: "Rename a workspace or change its color, as the sidebar's menu does",
  args: "<workspace>",
  details:
    "Give --name, --color or both. The color marks the workspace in the sidebar and the agent\n" +
    `view; ${WORKSPACE_COLOR_AUTO} leaves it to the app. A worktree is shown under its workspace and\n` +
    "takes its color, so it is not edited here. Another workspace's is changed with the user's leave.",
  flags: {
    name: { type: "string", value: "NAME", description: "The name the sidebar shows" },
    color: COLOR_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "workspace") as [string];
    const name = (flags.name as string | undefined)?.trim();
    const color = colorFlag(flags.color);
    if (flags.name !== undefined && !name) throw new CliUsageError("--name is empty");
    if (name === undefined && color === undefined) {
      throw new CliUsageError("give --name, --color or both");
    }
    const target = sidebarWorkspace(ctx, selector);
    const edit = {
      ...(name !== undefined && name !== target.name ? { name } : {}),
      ...(color !== undefined && color !== target.color ? { color } : {}),
    };
    if (Object.keys(edit).length === 0) {
      return output(`${target.name} is as asked.`, workspaceJson(ctx, target));
    }
    await mayChange(ctx, target, { kind: "workspaceEdit" });
    const changed = ctx.services.editWorkspace(target.id, edit);
    const parts = [
      ...(edit.name !== undefined ? [`renamed from ${target.name}`] : []),
      ...(edit.color !== undefined ? [`color ${changed.color}`] : []),
    ];
    return output(
      `${changed.name} (${shortId(changed.id)}): ${parts.join(", ")}.`,
      workspaceJson(ctx, changed),
    );
  },
};

const GROUP_NAMES = { pinned: "pinned workspaces", unpinned: "workspaces not pinned" } as const;

const workspaceMove: CliCommand = {
  path: ["workspace", "move"],
  summary: "Move a workspace up or down the sidebar, as dragging it does",
  args: "<workspace>",
  details:
    "Give one of the flags. Next to a workspace of the other group, it is pinned or unpinned\n" +
    "with it; --top and --bottom keep it in its own.",
  flags: {
    before: { type: "string", value: "WORKSPACE", description: "Put it just above WORKSPACE" },
    after: { type: "string", value: "WORKSPACE", description: "Put it just below WORKSPACE" },
    top: {
      type: "boolean",
      description: "Put it first of its group: the pinned ones, or the rest",
    },
    bottom: { type: "boolean", description: "Put it last of its group" },
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "workspace") as [string];
    const before = flags.before as string | undefined;
    const after = flags.after as string | undefined;
    const given = [before !== undefined, after !== undefined, flags.top === true, flags.bottom];
    if (given.filter((g) => g === true).length !== 1) {
      throw new CliUsageError("give one of --before, --after, --top or --bottom");
    }
    const target = sidebarWorkspace(ctx, selector);
    const own = target.pinned ? "pinned" : "unpinned";
    let to: WorkspaceMove;
    let where: string;
    const next = before ?? after;
    if (next !== undefined) {
      const anchor = sidebarWorkspace(ctx, next);
      if (anchor.id === target.id) throw new CliError("a workspace does not go next to itself");
      const group = anchor.pinned ? "pinned" : "unpinned";
      to = before !== undefined ? { beforeId: anchor.id, group } : { afterId: anchor.id, group };
      where = `${before !== undefined ? "above" : "below"} ${anchor.name}`;
    } else {
      const first = orderedWorkspaces(ctx.services.listWorkspaces()).find(
        (w) => !w.task && w.pinned === target.pinned && w.id !== target.id,
      );
      to = flags.top === true && first ? { beforeId: first.id, group: own } : { group: own };
      where = `${flags.top === true ? "first" : "last"} of the ${GROUP_NAMES[own]}`;
    }
    await mayChange(ctx, target, { kind: "workspaceMove" });
    const moved = ctx.services.moveWorkspace(target.id, to);
    const flipped =
      moved.pinned === target.pinned
        ? ""
        : moved.pinned
          ? "; it is pinned now"
          : "; it is unpinned";
    return output(`Moved ${moved.name} ${where}${flipped}.`, workspaceJson(ctx, moved));
  },
};

const workspaceDismissNotifications: CliCommand = {
  path: ["workspace", "dismiss-notifications"],
  args: "[workspace]",
  summary: "Clear a workspace's terminal-agent notification indicators",
  async run(ctx, { positionals }) {
    if (positionals.length > 1) throw new CliUsageError("give at most one workspace");
    const workspace = resolveWorkspace(ctx, positionals[0]);
    await mayChange(ctx, workspace, {
      kind: "workspaceEdit",
      detail: "clear notification indicators",
    });
    await ctx.services.ui("workspace.dismissNotifications", { workspaceId: workspace.id });
    return output(`Cleared notification indicators in ${workspace.name}.`, {
      workspaceId: workspace.id,
    });
  },
};

export const workspaceCommands: CliCommand[] = [
  status,
  workspaceList,
  workspaceCurrent,
  workspaceSwitch,
  workspaceDismissNotifications,
  workspaceAdd,
  workspaceRemove,
  workspaceEdit,
  workspacePinCommand(true),
  workspacePinCommand(false),
  workspaceMove,
  worktreeList,
  worktreeSwitch,
  worktreeNew,
  worktreeClaudeCreate,
  worktreeClaudeRemove,
  worktreeRemove,
];
