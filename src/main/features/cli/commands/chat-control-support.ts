import type { ChatPanel } from "../../../../../packages/remote-protocol/src";
import type { CliTabInfo } from "../../../../shared/cli/ui";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, type ParsedArgs } from "../args";
import { type CliContext, CliError, resolveWorkspace } from "../context";
import { ago, clockAt, oneLine } from "../format";
import { resolveChat } from "./chat";

export interface ChatTarget {
  readonly workspace: WorkspaceMeta;
  readonly tab: CliTabInfo;
  readonly ref: { readonly workspaceId: string; readonly tabId: string };
}

export async function chatTarget(
  ctx: CliContext,
  flags: ParsedArgs["flags"],
  selector: string,
): Promise<ChatTarget> {
  const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
  const tab = await resolveChat(ctx, workspace, selector);
  return { workspace, tab, ref: { workspaceId: workspace.id, tabId: tab.id } };
}

export async function otherChat(
  ctx: CliContext,
  flags: ParsedArgs["flags"],
  selector: string,
): Promise<ChatTarget> {
  const target = await chatTarget(ctx, flags, selector);
  if (target.tab.id === ctx.caller.tabId) {
    throw new CliError("that is this tab; nexus changes only other tabs");
  }
  return target;
}

export function claudeOnly({ tab }: ChatTarget, what: string): void {
  if (tab.type !== "claude") throw new CliError(`only a Claude tab can ${what}`);
}

export function placeArg(text: string, what = "message"): number {
  const match = /^#?(\d+)$/.exec(text.trim());
  if (!match) {
    throw new CliUsageError(
      `<${what}> is the number chat read shows by it, not "${text}" (a shell drops a # and what follows)`,
    );
  }
  return Number(match[1]);
}

export function named({ tab }: ChatTarget): string {
  return `${tab.title} (${shortId(tab.id)})`;
}

export function when(at: number, now: number): string {
  const ahead = at > now;
  const hours = Math.abs(now - at) / 3_600_000;
  if (hours < 48) {
    if (!ahead) return ago(at, now);
    const minutes = Math.round((at - now) / 60_000);
    return minutes < 60 ? `in ${minutes}m` : `in ${Math.round(minutes / 60)}h`;
  }
  const days = Math.round(hours / 24);
  return ahead ? `in ${days}d` : `${days}d ago`;
}

const TODO_MARKS: Readonly<Record<string, string>> = {
  completed: "[x]",
  in_progress: "[>]",
};

export function panelText(title: string, panel: ChatPanel, now: number): string {
  const blocks: string[] = [];
  const block = (head: string, lines: readonly string[]) => {
    if (lines.length > 0) blocks.push([head, ...lines.map((l) => `  ${l}`)].join("\n"));
  };
  if (panel.goal) blocks.push(`Goal, ${panel.goal.status}: ${oneLine(panel.goal.condition, 300)}`);
  block(
    "To-dos:",
    panel.todos.map((todo) => `${TODO_MARKS[todo.status] ?? "[ ]"} ${oneLine(todo.content, 200)}`),
  );
  block(
    "Tasks (chat stop-task <tab> <id>):",
    panel.tasks.map((task) => {
      const doing = task.activity ? ` · ${oneLine(task.activity, 80)}` : "";
      return `${task.taskId}  ${task.status}  ${oneLine(task.description, 120)}${doing}`;
    }),
  );
  block(
    "Subagents:",
    panel.agents.map((agent) => `${agent.status}  ${oneLine(agent.description, 120)}`),
  );
  block(
    "Changed files:",
    panel.changedFiles.map((file) => {
      const counts = [
        file.added !== undefined ? `+${file.added}` : "",
        file.removed !== undefined ? `-${file.removed}` : "",
      ].filter(Boolean);
      return counts.length > 0 ? `${file.path}  ${counts.join(" ")}` : file.path;
    }),
  );
  const usage: string[] = [];
  if (panel.context) {
    const { usedTokens, maxTokens } = panel.context;
    const percent = Math.round((usedTokens / maxTokens) * 100);
    usage.push(
      `Context: ${usedTokens.toLocaleString("en-US")} of ${maxTokens.toLocaleString("en-US")} tokens (${percent}%)`,
    );
  }
  if (panel.costUsd !== undefined) usage.push(`Cost: $${panel.costUsd.toFixed(2)}`);
  if (panel.planLimits && panel.planLimits.length > 0) {
    const limits = panel.planLimits.map((meter) => {
      const name = meter.scope ? `${meter.kind} (${meter.scope})` : meter.kind;
      const resets = meter.resetsAt !== undefined ? `, resets ${when(meter.resetsAt, now)}` : "";
      return `${name} ${Math.round(meter.percent)}%${resets}`;
    });
    usage.push(`Plan limits: ${limits.join("; ")}`);
  }
  if (panel.rateLimit) {
    const resets =
      panel.rateLimit.resetsAt !== undefined
        ? `, resets ${when(panel.rateLimit.resetsAt, now)}`
        : "";
    usage.push(`Rate limit: ${panel.rateLimit.status}${resets}`);
  }
  const going = panel.limitResume && limitResumeLine(panel.limitResume, now);
  if (going) usage.push(`Usage limit: ${going}`);
  if (usage.length > 0) blocks.push(usage.join("\n"));
  if (panel.mcp && panel.mcp.length > 0) {
    blocks.push(
      `MCP: ${panel.mcp.map((server) => `${server.name} (${server.status})`).join(", ")}`,
    );
  }
  if (panel.remoteControl?.available) {
    const { enabled, url } = panel.remoteControl;
    blocks.push(`Remote Control: ${enabled ? `on${url ? ` (${url})` : ""}` : "off"}`);
  }
  block(
    "Held messages (chat unsend / chat edit <tab> <id>):",
    (panel.held ?? []).map((held) => {
      const carries = [
        held.images ? `${held.images} image${held.images === 1 ? "" : "s"}` : "",
        held.files ? `${held.files} file${held.files === 1 ? "" : "s"}` : "",
      ].filter(Boolean);
      const extra = carries.length > 0 ? ` [${carries.join(", ")}]` : "";
      return `${held.id}  ${oneLine(held.text, 200)}${extra}`;
    }),
  );
  return blocks.length > 0 ? `${title}\n\n${blocks.join("\n\n")}` : `${title}: its panel is empty.`;
}

function limitResumeLine(
  resume: NonNullable<ChatPanel["limitResume"]>,
  now: number,
): string | undefined {
  const resets = resume.resetsAt !== undefined ? `, resets ${clockAt(resume.resetsAt, now)}` : "";
  switch (resume.state) {
    case "waiting":
      return resume.at !== undefined
        ? `reached; the app sends a message to go on at ${clockAt(resume.at, now)}`
        : `reached${resets}`;
    case "unknown":
      return "reached; when it resets is not known, so nothing goes on by itself";
    case "cancelled":
      return `reached${resets}; going on by itself was cancelled`;
    case "gave_up":
      return `still reached after ${resume.tries ?? 0} tries${resets}; the app no longer goes on by itself`;
    default:
      return undefined;
  }
}

export function withoutAccount(panel: ChatPanel): ChatPanel {
  if (!panel.session?.account) return panel;
  const { account: _, ...session } = panel.session;
  return { ...panel, session };
}
