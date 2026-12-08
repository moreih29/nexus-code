import type { CliTabInfo } from "../../../../shared/cli/ui";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { type TerminalState, terminalState } from "../agent-state";
import { CliUsageError, type ParsedArgs, parseDuration } from "../args";
import { type CliContext, CliError, resolveTab, resolveWorkspace } from "../context";
import { type CliOutput, output } from "../registry";
import { DEFAULT_QUIET_MS, DEFAULT_WAIT_MS, MAX_WAIT_MS, type WaitResult } from "../wait";
import { orderedWorkspaces } from "./workspace-list";

export async function workspaceTabs(ctx: CliContext, workspaceId: string): Promise<CliTabInfo[]> {
  return (await ctx.services.ui("tabs.list", { workspaceId })).tabs;
}

export async function resolveTerminal(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  selector: string,
): Promise<CliTabInfo> {
  const tabs = (await workspaceTabs(ctx, workspace.id)).filter((t) => t.type === "terminal");
  return resolveTab(ctx, tabs, selector, `terminal in ${workspace.name}`);
}

export async function resolveAnyTab(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  selector: string,
): Promise<CliTabInfo> {
  return resolveTab(
    ctx,
    await workspaceTabs(ctx, workspace.id),
    selector,
    `tab in ${workspace.name}`,
  );
}

export function checkTypable(ctx: CliContext, workspace: WorkspaceMeta, tab: CliTabInfo): void {
  if (tab.id === ctx.caller.tabId) {
    throw new CliError("that is this terminal; nexus types only into other terminals");
  }
  if (tab.dead) throw new CliError(`${tab.title} has exited`);
  refuseWhileAsking(ctx, workspace, tab);
}

export function refuseWhileAsking(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  tab: CliTabInfo,
): void {
  if (ctx.services.claudeStatus(workspace.id, tab.id)?.status === "permissionPending") {
    throw new CliError(
      "Claude Code there is waiting for the user to allow a tool; that is for the user to answer",
    );
  }
}

export const WAIT_FLAGS = {
  timeout: {
    type: "string",
    value: "DURATION",
    description: "Stop waiting after DURATION, such as 90s or 5m (default 10m, at most 30m)",
  },
  quiet: {
    type: "string",
    value: "DURATION",
    description: "How long an agent told by its output must stay still to be idle (default 5s)",
  },
} as const;

export const IDLE_DETAILS =
  "Idle means: Claude Code ended its turn or waits for the user; Codex and other agents raised\n" +
  "a notification or stopped printing; a shell is back at its prompt. When the wait runs out,\n" +
  "nexus exits with 124.";

export function waitTimes(flags: ParsedArgs["flags"]): { timeoutMs: number; quietMs: number } {
  const timeoutMs =
    flags.timeout === undefined
      ? DEFAULT_WAIT_MS
      : parseDuration(flags.timeout as string, "timeout");
  if (timeoutMs > MAX_WAIT_MS) throw new CliUsageError("--timeout is at most 30m");
  const quietMs =
    flags.quiet === undefined ? DEFAULT_QUIET_MS : parseDuration(flags.quiet as string, "quiet");
  return { timeoutMs, quietMs };
}

export function quietGiven(
  flags: ParsedArgs["flags"],
  times: { quietMs: number },
): { quietMs?: number } {
  return flags.quiet === undefined ? {} : { quietMs: times.quietMs };
}

export function waitOutput(
  text: string,
  json: Record<string, unknown>,
  result: WaitResult,
): CliOutput {
  return output(
    text,
    { ...json, state: result.state, ...(result.message ? { message: result.message } : {}) },
    result.done ? {} : { exitCode: 124 },
  );
}

export function scope(
  ctx: CliContext,
  flags: { all?: unknown; workspace?: unknown },
): WorkspaceMeta[] {
  if (flags.all === true) return orderedWorkspaces(ctx.services.listWorkspaces());
  return [resolveWorkspace(ctx, flags.workspace as string | undefined)];
}

interface TerminalRow {
  readonly workspace: WorkspaceMeta;
  readonly tab: CliTabInfo;
  readonly state: TerminalState;
}

export async function terminalRows(
  ctx: CliContext,
  workspaces: readonly WorkspaceMeta[],
): Promise<TerminalRow[]> {
  const rows: TerminalRow[] = [];
  for (const workspace of workspaces) {
    const tabs = await workspaceTabs(ctx, workspace.id);
    for (const tab of tabs) {
      if (tab.type !== "terminal") continue;
      rows.push({
        workspace,
        tab,
        state: terminalState(ctx.services, workspace.id, tab.id, tab.title),
      });
    }
  }
  return rows;
}

export function taskJson(workspace: WorkspaceMeta) {
  return workspace.task
    ? { branch: workspace.task.branch, parentWorkspaceId: workspace.task.parentId }
    : {};
}

export function rowJson(ctx: CliContext, row: TerminalRow) {
  return {
    id: row.tab.id,
    workspaceId: row.workspace.id,
    workspace: row.workspace.name,
    ...taskJson(row.workspace),
    title: row.tab.title,
    cwd: row.tab.cwd,
    current: row.tab.id === ctx.caller.tabId,
    ...(row.tab.dead ? { exited: true } : {}),
    ...row.state,
  };
}

export function stateText(row: TerminalRow): string {
  if (row.tab.dead) return "exited";
  return row.state.agent ? `${row.state.agent}:${row.state.state}` : row.state.state;
}
