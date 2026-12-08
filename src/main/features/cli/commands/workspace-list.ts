import type { CliView } from "../../../../shared/cli/ui";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { compareWorkspaceOrder } from "../../../../shared/workspace-order";
import { exactArgs } from "../args";
import {
  type CliContext,
  type CliDevice,
  describeLocation,
  pick,
  resolveWorkspace,
} from "../context";
import { table } from "../format";
import { type CliCommand, type CliOutput, output } from "../registry";
import { DEVICE_FLAG, deviceFlag, deviceRef, peerSessions, resolveDevice } from "../remote";
import { WORKSPACE_FLAG } from "./flags";
import { groupsOf } from "./layout-support";

export function workspaceJson(ctx: CliContext, workspace: WorkspaceMeta) {
  const shown = ctx.services.shownTab();
  return {
    id: workspace.id,
    name: workspace.name,
    location: workspace.location,
    pinned: workspace.pinned,
    color: workspace.color,
    current: workspace.id === ctx.caller.workspaceId,
    shown: shown?.workspaceId === workspace.id,
    ...(workspace.task
      ? {
          worktree: {
            parentId: workspace.task.parentId,
            branch: workspace.task.branch,
            path: workspace.task.worktreePath,
          },
        }
      : {}),
  };
}

function marks(ctx: CliContext, workspace: WorkspaceMeta): string {
  const shown = ctx.services.shownTab();
  return [
    workspace.pinned ? "pinned" : "",
    workspace.id === ctx.caller.workspaceId ? "current" : "",
    shown?.workspaceId === workspace.id ? "shown" : "",
  ]
    .filter(Boolean)
    .join(",");
}

export function orderedWorkspaces(workspaces: readonly WorkspaceMeta[]): WorkspaceMeta[] {
  const roots = workspaces.filter((w) => !w.task).sort(compareWorkspaceOrder);
  const ordered: WorkspaceMeta[] = [];
  for (const root of roots) {
    ordered.push(root, ...workspaces.filter((w) => w.task?.parentId === root.id));
  }
  for (const w of workspaces) if (!ordered.includes(w)) ordered.push(w);
  return ordered;
}

async function viewSeen(ctx: CliContext): Promise<{ view: CliView; panels: number } | null> {
  try {
    const { view, root } = await ctx.services.ui("agentView.get", {});
    return { view, panels: groupsOf(root).length };
  } catch {
    return null;
  }
}

export const status: CliCommand = {
  path: ["status"],
  summary: "Show where this terminal is and what the user is looking at",
  details:
    "In the agent view, the user sees the session in front of its active panel; nexus view\n" +
    "layout shows the rest.",
  async run(ctx) {
    const shown = ctx.services.shownTab();
    const shownWorkspace = shown
      ? ctx.services.listWorkspaces().find((w) => w.id === shown.workspaceId)
      : undefined;
    const seen = await viewSeen(ctx);
    const sees = `user sees: ${shownWorkspace ? `${shownWorkspace.name} (${shortId(shownWorkspace.id)}), tab ${shortId(shown?.tabId ?? "")}` : "nothing"}`;
    const viewLine = seen
      ? [
          `view:      ${
            seen.view === "agents"
              ? `the agent view, ${seen.panels} panel${seen.panels === 1 ? "" : "s"}`
              : "the workspaces"
          }`,
        ]
      : [];
    const viewJson = seen ? { view: seen.view } : {};
    const workspace = resolveWorkspace(ctx, undefined);
    const text = [
      `NexusCode ${ctx.services.appVersion}`,
      `workspace: ${workspace.name} (${shortId(workspace.id)}) ${describeLocation(workspace)}`,
      `terminal:  ${shortId(ctx.caller.tabId)}`,
      ...viewLine,
      sees,
    ].join("\n");
    return output(text, {
      version: ctx.services.appVersion,
      workspace: workspaceJson(ctx, workspace),
      tabId: ctx.caller.tabId,
      ...viewJson,
      shown,
    });
  },
};

async function peerWorkspaceList(ctx: CliContext, device: CliDevice): Promise<CliOutput> {
  const { workspaces } = await peerSessions(ctx, device);
  const rows = workspaces.map((w) => [
    shortId(w.id),
    w.parentId ? `  ${w.name}` : w.name,
    w.parentId ? `worktree${w.git?.branch ? `:${w.git.branch}` : ""}` : "workspace",
    w.pinned ? "pinned" : "",
    w.path,
  ]);
  return output(
    table(["ID", "NAME", "KIND", "", "PATH"], rows) || `"${device.name}" has no workspaces.`,
    workspaces.map((w) => ({ ...w, device: deviceRef(device) })),
  );
}

export const workspaceList: CliCommand = {
  path: ["workspace", "list"],
  summary: "List the workspaces and their worktrees, in the sidebar's order",
  flags: { device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) return peerWorkspaceList(ctx, device);
    const workspaces = orderedWorkspaces(ctx.services.listWorkspaces());
    const rows = workspaces.map((w) => [
      shortId(w.id),
      w.task ? `  ${w.name}` : w.name,
      w.task ? `worktree:${w.task.branch}` : w.location.kind,
      marks(ctx, w),
      describeLocation(w),
    ]);
    return output(
      table(["ID", "NAME", "KIND", "", "LOCATION"], rows),
      workspaces.map((w) => workspaceJson(ctx, w)),
    );
  },
};

export const workspaceCurrent: CliCommand = {
  path: ["workspace", "current"],
  summary: "Show this terminal's workspace",
  async run(ctx) {
    const workspace = resolveWorkspace(ctx, undefined);
    return output(
      `${workspace.name} (${workspace.id})\n${describeLocation(workspace)}`,
      workspaceJson(ctx, workspace),
    );
  },
};

async function show(ctx: CliContext, workspace: WorkspaceMeta) {
  await ctx.services.ui("workspace.show", { workspaceId: workspace.id });
  return output(
    `Showing ${workspace.name} (${shortId(workspace.id)}).`,
    workspaceJson(ctx, workspace),
  );
}

export const workspaceSwitch: CliCommand = {
  path: ["workspace", "switch"],
  summary: "Show a workspace or worktree to the user, as clicking it in the sidebar does",
  args: "<workspace>",
  async run(ctx, { positionals }) {
    const [selector] = exactArgs(positionals, "workspace") as [string];
    return show(ctx, resolveWorkspace(ctx, selector));
  },
};

export function worktreeFamily(ctx: CliContext, workspace: WorkspaceMeta): WorkspaceMeta[] {
  const all = ctx.services.listWorkspaces();
  const root = workspace.task
    ? (all.find((w) => w.id === workspace.task?.parentId) ?? workspace)
    : workspace;
  return [root, ...all.filter((w) => w.task?.parentId === root.id)];
}

export const worktreeList: CliCommand = {
  path: ["worktree", "list"],
  summary: "List a workspace's worktrees, the workspace itself first",
  flags: { workspace: WORKSPACE_FLAG },
  async run(ctx, { flags }) {
    const family = worktreeFamily(
      ctx,
      resolveWorkspace(ctx, flags.workspace as string | undefined),
    );
    const rows = family.map((w) => [
      shortId(w.id),
      w.name,
      w.task ? w.task.branch : "(workspace)",
      marks(ctx, w),
      w.task ? w.task.worktreePath : describeLocation(w),
    ]);
    return output(
      table(["ID", "NAME", "BRANCH", "", "PATH"], rows),
      family.map((w) => workspaceJson(ctx, w)),
    );
  },
};

export const worktreeSwitch: CliCommand = {
  path: ["worktree", "switch"],
  summary: "Show one of this workspace's worktrees to the user",
  args: "<worktree>",
  details:
    "A worktree is named by id, id prefix, name or branch; the workspace they belong to, by\n" +
    "its id or name.",
  async run(ctx, { positionals }) {
    const [selector] = exactArgs(positionals, "worktree") as [string];
    return show(ctx, pickWorktree(worktreeFamily(ctx, resolveWorkspace(ctx, undefined)), selector));
  },
};

export function pickWorktree(family: readonly WorkspaceMeta[], selector: string): WorkspaceMeta {
  return (
    family.find((w) => w.task?.branch === selector) ??
    pick(
      family,
      selector,
      (w) => w.id,
      (w) => w.name,
      "worktree",
    )
  );
}
