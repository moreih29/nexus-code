import type { CliTaskStart } from "../../../../shared/cli/ui";
import type { WorkspaceLocation, WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, exactArgs } from "../args";
import { type CliContext, CliError, resolveWorkspace } from "../context";
import { type CliCommand, output } from "../registry";
import {
  changePeerCli,
  DEVICE_FLAG,
  deviceFlag,
  deviceRef,
  peerSessions,
  pickPeerWorkspace,
  requirePeerCli,
  resolveDevice,
} from "../remote";
import { mayExecute } from "../sandbox";
import { openerOf, senderOf } from "../sender";
import { chatAgentFlag } from "./chat";
import {
  ATTACH_FLAGS,
  attachedLabel,
  attachedOf,
  attaches,
  checkPeerAttached,
} from "./chat-attach";
import { sendAttached } from "./chat-new-set";
import { sendAttachedToPeer } from "./chat-remote";
import { WORKSPACE_FLAG } from "./flags";

import { pickWorktree, workspaceJson, worktreeFamily } from "./workspace-list";

export const TASK_TIMEOUT_MS = 5 * 60_000;

const NOT_AN_AGENT = "it runs a terminal, and --file and --image go to an agent tab";

export const worktreeNew: CliCommand = {
  path: ["worktree", "new"],
  summary: "Make a worktree on a new branch, with an agent started in it",
  args: "<name>",
  details:
    "As New Task in the app: a branch named after <name> from the workspace's HEAD, its worktree,\n" +
    "and a Claude or Codex tab there that is sent --prompt as its first message: --agent's, else\n" +
    "the task agent's (Settings › Agents; Claude by default). --command runs a command in a\n" +
    "terminal instead, with --prompt as its last argument. An empty one (--command=, which every\n" +
    'shell passes; PowerShell drops "") makes the worktree with no tab: a plain shell opens when\n' +
    "the user opens it, and terminal new --workspace <its id> opens one now. It starts behind the\n" +
    "user's view unless --show. The tab's id is printed for chat wait/read/send (a terminal's\n" +
    "for terminal wait/read/send), which reach it with --workspace <its id>. --file and --image\n" +
    "go with the agent's first message, as chat send attaches them.",
  flags: {
    prompt: { type: "string", value: "TEXT", description: "The agent's first prompt" },
    ...ATTACH_FLAGS,
    agent: {
      type: "string",
      value: "AGENT",
      description: "Open a claude or codex tab instead of the task agent's",
    },
    command: {
      type: "string",
      value: "CMD",
      description: 'Run CMD in a terminal instead, as "gemini" or "claude --model opus"',
    },
    show: { type: "boolean", description: "Switch the user to it" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [name] = exactArgs(positionals, "name") as [string];
    const prompt = (flags.prompt as string | undefined) ?? "";
    if (flags.agent !== undefined && flags.command !== undefined) {
      throw new CliUsageError("--agent and --command do not go together");
    }
    const start: CliTaskStart | undefined =
      flags.command !== undefined
        ? { command: flags.command as string }
        : flags.agent !== undefined
          ? { agent: chatAgentFlag(flags.agent, "claude") }
          : undefined;
    if (start && "command" in start && attaches(flags)) {
      throw new CliUsageError("--file and --image go to an agent tab; omit --command");
    }
    const device = await resolveDevice(ctx, deviceFlag(flags));
    const given = attaches(flags) ? await attachedOf(ctx, flags) : undefined;
    if (device) {
      requirePeerCli(ctx, device);
      if (given) checkPeerAttached(device, given);
      const { workspaces } = await peerSessions(ctx, device, ctx.signal);
      const selected = pickPeerWorkspace(device, workspaces, flags.workspace as string | undefined);
      const created = await changePeerCli(ctx, device, "worktree.new", {
        workspaceId: selected.parentId ?? selected.id,
        name,
        prompt: given ? "" : prompt,
        ...(start ? { start } : {}),
        show: flags.show === true,
      });
      const failed = given
        ? created.tabId !== undefined && "agent" in created.start
          ? await sendAttachedToPeer(ctx, device, created.workspaceId, created.tabId, prompt, given)
          : NOT_AN_AGENT
        : undefined;
      const reach = `--workspace ${created.workspaceId} --device ${device.id}`;
      const wait = created.tabId
        ? `nexus ${"agent" in created.start ? "chat" : "terminal"} wait ${created.tabId} ${reach}`
        : undefined;
      const unsent = failed === undefined ? "" : `\nThe prompt was not sent: ${failed}.`;
      return output(
        `Made worktree ${name} (${shortId(created.workspaceId)}) on "${device.name}".${wait ? `\n  ${wait}` : ""}${unsent}`,
        {
          ...created,
          device: deviceRef(device),
          ...(wait ? { wait } : {}),
          ...(failed === undefined ? {} : { error: failed }),
        },
        failed === undefined ? undefined : { exitCode: 1 },
      );
    }
    const [parent] = worktreeFamily(
      ctx,
      resolveWorkspace(ctx, flags.workspace as string | undefined),
    ) as [WorkspaceMeta];
    const body = [flags.command as string | undefined, prompt, given && attachedLabel(given)]
      .filter((part): part is string => typeof part === "string" && part.trim() !== "")
      .join("\n\n");
    await mayExecute(ctx, parent, {
      kind: "worktreeNew",
      detail: name,
      ...(start && "command" in start && start.command.trim() ? { terminal: true } : {}),
      ...(body !== "" ? { body } : {}),
    });
    const sender = await senderOf(ctx);
    const from = prompt.trim() !== "" && !given ? sender : undefined;
    const openedBy = openerOf(sender);
    ctx.signal?.throwIfAborted();
    const created = await ctx.services.ui(
      "task.create",
      {
        parentId: parent.id,
        name,
        prompt: given ? "" : prompt,
        ...(start ? { start } : {}),
        show: flags.show === true,
        createdBy: ctx.caller,
        ...(from ? { from } : {}),
        ...(openedBy ? { openedBy } : {}),
      },
      TASK_TIMEOUT_MS,
    );
    const { workspaceId, tabId } = created;
    const failed = given
      ? tabId !== undefined && "agent" in created.start
        ? await sendAttached(ctx, { workspaceId, tabId }, prompt, given, sender)
        : NOT_AN_AGENT
      : undefined;
    const prompted = (prompt.trim() !== "" || given !== undefined) && failed === undefined;
    const command = "command" in created.start ? created.start.command : undefined;
    if (tabId !== undefined && command !== undefined && command !== "" && prompted) {
      ctx.services.startedAgents.mark({ workspaceId, tabId }, ctx.services.clock.now());
    }
    const made = ctx.services.listWorkspaces().find((w) => w.id === workspaceId);
    const where = made?.task ? ` on branch ${made.task.branch}, at ${made.task.worktreePath}` : "";
    const reach = `--workspace ${shortId(workspaceId)}`;
    const id = tabId !== undefined ? shortId(tabId) : "";
    let runs: string;
    if (tabId === undefined) {
      runs =
        "It has no tab yet: a plain shell opens when the user opens it. To open one now:\n" +
        `  nexus terminal new ${reach}`;
    } else if ("agent" in created.start) {
      const tab = `Its ${created.start.agent === "claude" ? "Claude" : "Codex"} tab ${id}`;
      runs = prompted
        ? `${tab} was sent the prompt. To wait for it:\n  nexus chat wait ${id} ${reach}`
        : `${tab} waits for a message; chat commands reach it with ${reach}.`;
    } else {
      runs =
        `Its terminal ${id} runs ${command}${prompted ? " with the prompt" : ""}. To wait for it:\n` +
        `  nexus terminal wait ${id} ${reach}`;
    }
    const unsent = failed === undefined ? "" : `\nThe prompt was not sent: ${failed}.`;
    return output(
      `Made worktree ${made?.name ?? name} (${shortId(workspaceId)})${where}.\n${runs}${unsent}`,
      {
        ...(made ? workspaceJson(ctx, made) : { id: workspaceId, name }),
        ...(tabId !== undefined ? { tabId } : {}),
        ...created.start,
        ...(failed === undefined ? {} : { error: failed }),
      },
      failed === undefined ? undefined : { exitCode: 1 },
    );
  },
};

function claudeWorktreeName(name: string): string {
  const agent = /^agent-([0-9a-f]{8,})$/i.exec(name);
  return agent ? `agent-${agent[1].slice(0, 7)}` : name;
}

function taskFolder(task: WorkspaceMeta): string {
  return task.location.kind === "local" ? task.location.rootPath : task.location.remotePath;
}

function hookField(ctx: CliContext, event: string, key: string): string {
  let value: unknown;
  try {
    value = (JSON.parse(ctx.invocation.stdin ?? "") as Record<string, unknown>)[key];
  } catch {
    throw new CliError(`stdin is not the ${event} hook's JSON`);
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw new CliError(`the ${event} hook's JSON has no ${key}`);
  }
  return value.trim();
}

const bare = (folder: string) => folder.replace(/(?<=.)[\\/]+$/, "");

export const worktreeClaudeCreate: CliCommand = {
  path: ["worktree", "claude-create"],
  summary: "Make the worktree Claude Code asks for, as a task, and print its folder",
  args: "-",
  details:
    "Claude Code's WorktreeCreate hook, which the claude wrapper adds: the hook's JSON comes on\n" +
    "stdin. As worktree new with an empty --command, a task with no tab behind the user's\n" +
    "view; Claude Code works in the folder printed, so a worktree it makes for itself or a\n" +
    "subagent shows as a task.",
  hidden: true,
  async run(ctx, { positionals }) {
    const [source] = exactArgs(positionals, "-") as [string];
    if (source !== "-") throw new CliUsageError('give "-" to read the hook\'s JSON from stdin');
    const name = hookField(ctx, "WorktreeCreate", "name");
    const [parent] = worktreeFamily(ctx, resolveWorkspace(ctx, undefined)) as [WorkspaceMeta];
    await mayExecute(ctx, parent, { kind: "worktreeNew", detail: name, body: name });
    const { workspaceId } = await ctx.services.ui(
      "task.create",
      {
        parentId: parent.id,
        name: claudeWorktreeName(name),
        prompt: "",
        start: { command: "" },
        show: false,
        createdBy: ctx.caller,
      },
      TASK_TIMEOUT_MS,
    );
    const made = ctx.services.listWorkspaces().find((w) => w.id === workspaceId);
    if (!made) throw new CliError("the worktree's task is gone");
    const folder = taskFolder(made);
    return output(folder, { ...workspaceJson(ctx, made), folder });
  },
};

export const worktreeClaudeRemove: CliCommand = {
  path: ["worktree", "claude-remove"],
  summary: "Delete the worktree Claude Code is done with, made by claude-create",
  args: "-",
  details:
    "Claude Code's WorktreeRemove hook, which the claude wrapper adds: the hook's JSON comes on\n" +
    "stdin. Claude Code asks for it when a subagent's worktree is left with no changes, or when\n" +
    "the user has a worktree removed. The task at that folder goes as worktree remove takes it,\n" +
    "without --force, and its branch only if git finds it merged. One this terminal did not make\n" +
    "asks the user first. A folder no task has fails, so Claude Code keeps it.",
  hidden: true,
  async run(ctx, { positionals }) {
    const [source] = exactArgs(positionals, "-") as [string];
    if (source !== "-") throw new CliUsageError('give "-" to read the hook\'s JSON from stdin');
    const folder = bare(hookField(ctx, "WorktreeRemove", "worktree_path"));
    const target = worktreeFamily(ctx, resolveWorkspace(ctx, undefined)).find(
      (w) => w.task && [taskFolder(w), w.task.worktreePath].some((f) => bare(f) === folder),
    );
    const task = target?.task;
    if (!target || !task) throw new CliError(`no worktree of this workspace is at ${folder}`);
    if (target.id === ctx.caller.workspaceId) {
      throw new CliError("this terminal is in that worktree; remove it from another terminal");
    }
    const made = task.createdBy;
    const own = made?.workspaceId === ctx.caller.workspaceId && made.tabId === ctx.caller.tabId;
    await mayExecute(
      ctx,
      target,
      { kind: "worktreeRemove", body: folder },
      { skipWorkspacePolicy: own },
    );
    await ctx.services.ui(
      "task.remove",
      { taskId: target.id, force: false, deleteBranch: "merged" },
      TASK_TIMEOUT_MS,
    );
    return output(`Removed worktree ${target.name} (${shortId(target.id)}).`, {
      id: target.id,
      name: target.name,
      branch: task.branch,
      path: task.worktreePath,
    });
  },
};

export const worktreeRemove: CliCommand = {
  path: ["worktree", "remove"],
  summary: "Delete a worktree with its terminals, and its branch if asked",
  args: "<worktree>",
  details:
    "As Delete Task in the app: its terminals close, programs running in them included, and its\n" +
    "folder is deleted. It is refused with uncommitted changes unless --force, and with unsaved\n" +
    "files. The branch stays unless --delete-branch. The user is asked first, as for other\n" +
    "changes outside this terminal's workspace.",
  flags: {
    force: {
      type: "boolean",
      description: "Delete it with its uncommitted changes, which are lost",
    },
    "delete-branch": { type: "boolean", description: "Delete its branch too" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "worktree") as [string];
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      requirePeerCli(ctx, device);
      const { workspaces } = await peerSessions(ctx, device, ctx.signal);
      const parent =
        flags.workspace === undefined
          ? undefined
          : pickPeerWorkspace(device, workspaces, flags.workspace as string);
      const familyId = parent?.parentId ?? parent?.id;
      const target = pickPeerWorkspace(
        device,
        workspaces.filter(
          (workspace) => workspace.parentId && (!familyId || workspace.parentId === familyId),
        ),
        selector,
      );
      const branchDeleted = flags["delete-branch"] === true;
      await changePeerCli(ctx, device, "worktree.remove", {
        workspaceId: target.id,
        force: flags.force === true,
        deleteBranch: branchDeleted,
      });
      return output(`Removed worktree ${target.name} on "${device.name}".`, {
        ...target,
        branchDeleted,
        device: deviceRef(device),
      });
    }
    const target = pickWorktree(
      worktreeFamily(ctx, resolveWorkspace(ctx, flags.workspace as string | undefined)),
      selector,
    );
    const task = target.task;
    if (!task) throw new CliError(`${target.name} is a workspace, not a worktree`);
    if (target.id === ctx.caller.workspaceId) {
      throw new CliError("this terminal is in that worktree; remove it from another terminal");
    }
    const deleteBranch = flags["delete-branch"] === true;
    await mayExecute(ctx, target, {
      kind: deleteBranch ? "worktreeRemoveBranch" : "worktreeRemove",
    });
    const { keptBranch, deletedBranch } = await ctx.services.ui(
      "task.remove",
      { taskId: target.id, force: flags.force === true, deleteBranch },
      TASK_TIMEOUT_MS,
    );
    const removed = `Removed worktree ${target.name} (${shortId(target.id)})`;
    const text = deletedBranch
      ? `${removed} and branch ${deletedBranch}.`
      : keptBranch
        ? `${removed}; branch ${keptBranch} is kept.`
        : `${removed}; it had no branch left.`;
    return output(text, {
      id: target.id,
      name: target.name,
      branch: task.branch,
      path: task.worktreePath,
      branchDeleted: Boolean(deletedBranch),
    });
  },
};

export function locationBeside(beside: WorkspaceLocation, folder: string): WorkspaceLocation {
  return beside.kind === "local"
    ? { kind: "local", rootPath: folder }
    : { ...beside, remotePath: folder };
}
